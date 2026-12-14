package invariant

import "github.com/shAsh-cy/switchyard/internal/core"

// postSlot indexes the per-transaction posting counters by protocol step.
type postSlot uint8

// Posting slots. slotNone marks postings that belong to no payment step, such
// as opening balances.
const (
	slotNone postSlot = iota
	slotReserve
	slotCommit
	slotVoid
	slotCredit
	slotCount
)

// slotByMsg maps the request kind recorded in a posting event to its slot.
var slotByMsg = [256]postSlot{
	core.MsgDebitReserve: slotReserve,
	core.MsgDebitCommit:  slotCommit,
	core.MsgDebitVoid:    slotVoid,
	core.MsgCredit:       slotCredit,
}

// slotNames names each slot by the request that causes it.
var slotNames = [slotCount]string{
	slotNone:    "opening",
	slotReserve: core.MsgDebitReserve.String(),
	slotCommit:  core.MsgDebitCommit.String(),
	slotVoid:    core.MsgDebitVoid.String(),
	slotCredit:  core.MsgCredit.String(),
}

// nodeSlots covers every NodeID value.
const nodeSlots = 256

// Accounts with a small number are stored densely, per bank.
const (
	accountsPerBankDense        = 1 << 12
	sparseAccountBit     uint64 = 1 << 63
)

// accountKey maps an AccountID to a table id: dense for the small account
// numbers the simulator uses, sparse (top bit set) otherwise.
func accountKey(a core.AccountID) uint64 {
	if n := a.Number(); n < accountsPerBankDense && a.Bank() < core.MaxNodes {
		return uint64(a.Bank())*accountsPerBankDense + n
	}
	return uint64(a) | sparseAccountBit
}

// accountFact is the mirror of one ledger account, built from postings.
type accountFact struct {
	balance core.Paise
	// opened is set by the account's first opening posting.
	opened bool
}

// bankFact summarises one bank's mirror.
type bankFact struct {
	// nonzero counts the bank's accounts whose mirror balance is not zero.
	nonzero int
}

// txnFact is what the events have shown about one transaction.
type txnFact struct {
	posts      [slotCount]uint8
	amount     core.Paise
	debitBank  core.NodeID
	creditBank core.NodeID
	sw         core.SwitchState
	psp        core.PSPState
	// open is true while the transaction counts towards facts.unsettled.
	open bool
	// What the Prune events removed: the switch's record, and each bank
	// side with the state it held and the bank that held it. Auditors read
	// a pruned record as still holding that state (snapshot.fillPruned).
	swPruned     bool
	prunedDebit  core.DebitState
	prunedCredit core.CreditState
	debitAt      core.NodeID
	creditAt     core.NodeID
}

// facts is the state that every incremental checker reads: a mirror of every
// ledger account, the switch and PSP state of every transaction, and the
// postings per transaction and step. The Monitor applies each event to it
// after the checkers have seen the event, so checkers compare the event
// against the state before it.
type facts struct {
	accounts table[accountFact]
	txns     table[txnFact]
	banks    [nodeSlots]bankFact
	// initial is the total of the first opening posting of every account:
	// the money the banks issued. A second opening of one account, or any
	// other posting out of a funding account, is an I1 violation and does
	// not count.
	initial core.Paise
	// switchTxns counts transactions with a switch state.
	switchTxns int
	// unsettled counts transactions not yet terminal at both the switch and
	// the PSP with the same outcome.
	unsettled int
	// prunes counts Prune events of the switch and the banks.
	prunes int
	// seq and time stamp the last applied event.
	seq  uint64
	time core.Time
}

// balance returns the mirror balance of a.
func (f *facts) balance(a core.AccountID) core.Paise {
	if acc := f.accounts.get(accountKey(a)); acc != nil {
		return acc.balance
	}
	return 0
}

// txn returns the facts about t, or the zero value if none were recorded.
func (f *facts) txn(t core.TxnID) txnFact {
	if p := f.txns.get(uint64(t)); p != nil {
		return *p
	}
	return txnFact{}
}

// apply updates the facts with e.
func (f *facts) apply(e *core.Event) {
	f.seq, f.time = e.Seq, e.Time
	if e.Kind == core.EvPosting {
		f.applyPosting(e)
		return
	}
	if e.Kind == core.EvTransition {
		f.applyTransition(e)
		return
	}
	if e.Kind == core.EvPrune {
		f.applyPrune(e)
	}
}

// applyPrune records the state a pruned switch or bank record held. The
// PSP's records are audited only as its view lists them, so its prunes
// need no fact.
func (f *facts) applyPrune(e *core.Event) {
	switch {
	case e.Node == core.NodeSwitch:
		f.txns.at(uint64(e.Txn)).swPruned = true
	case e.Node.IsBank():
		t := f.txns.at(uint64(e.Txn))
		if d := core.DebitState(e.StateFrom); d != core.DebitNone {
			t.prunedDebit, t.debitAt = d, e.Node
		}
		if c := core.CreditState(e.StateTo); c != core.CreditNone {
			t.prunedCredit, t.creditAt = c, e.Node
		}
	default:
		return
	}
	f.prunes++
}

func (f *facts) applyPosting(e *core.Event) {
	if isOpening(e) {
		if to := f.accounts.at(accountKey(e.Account2)); !to.opened {
			to.opened = true
			f.initial += e.Amount
		}
	}
	f.adjust(e.Account, -e.Amount)
	f.adjust(e.Account2, e.Amount)
	slot := slotByMsg[e.Msg]
	if slot == slotNone || e.Txn == 0 {
		return
	}
	t := f.txns.at(uint64(e.Txn))
	if t.posts[slot] < ^uint8(0) {
		t.posts[slot]++
	}
	t.amount = e.Amount
	if slot == slotCredit {
		t.creditBank = e.Node
	} else {
		t.debitBank = e.Node
	}
}

// isOpening reports whether posting e opens an account: it moves money out
// of a funding account outside any payment, for a genesis account (MsgNone)
// or an OpenAccount request.
func isOpening(e *core.Event) bool {
	return e.Account.Kind() == core.KindFunding && e.Txn == 0 &&
		(e.Msg == core.MsgNone || e.Msg == core.MsgOpenAccount)
}

// opened reports whether a has had its opening posting.
func (f *facts) opened(a core.AccountID) bool {
	if acc := f.accounts.get(accountKey(a)); acc != nil {
		return acc.opened
	}
	return false
}

// adjust adds delta to the mirror of a. Overflow wraps; the I1 checker
// reports it before the posting is applied.
func (f *facts) adjust(a core.AccountID, delta core.Paise) {
	acc := f.accounts.at(accountKey(a))
	before := acc.balance
	acc.balance += delta
	bank := &f.banks[a.Bank()]
	if before == 0 && acc.balance != 0 {
		bank.nonzero++
	} else if before != 0 && acc.balance == 0 {
		bank.nonzero--
	}
}

func (f *facts) applyTransition(e *core.Event) {
	if e.Node != core.NodeSwitch && e.Node != core.NodePSP {
		return
	}
	t := f.txns.at(uint64(e.Txn))
	if e.Node == core.NodeSwitch {
		if t.sw == core.SwitchNone {
			f.switchTxns++
		}
		t.sw = core.SwitchState(e.StateTo)
		t.swPruned = false
	} else {
		t.psp = core.PSPState(e.StateTo)
	}
	open := !settled(t.sw, t.psp)
	if open != t.open {
		t.open = open
		if open {
			f.unsettled++
		} else {
			f.unsettled--
		}
	}
}

// settled reports whether a payment is terminal at the switch and the PSP
// holds the same outcome.
func settled(sw core.SwitchState, psp core.PSPState) bool {
	return sw.Terminal() && psp.Terminal() && sw.Status() == pspStatus(psp)
}

// pspStatus maps a PSP state to the status it reports.
func pspStatus(s core.PSPState) core.PaymentStatus {
	switch s {
	case core.PSPCompleted:
		return core.StatusCompleted
	case core.PSPFailed:
		return core.StatusFailed
	case core.PSPReversed:
		return core.StatusReversed
	case core.PSPSubmitted, core.PSPPending:
		return core.StatusPending
	case core.PSPNone:
		return core.StatusUnknown
	}
	return core.StatusUnknown
}
