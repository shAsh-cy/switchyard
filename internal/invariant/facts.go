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
	// initial is the total of opening postings out of funding accounts.
	initial core.Paise
	// switchTxns counts transactions with a switch state.
	switchTxns int
	// unsettled counts transactions not yet terminal at both the switch and
	// the PSP with the same outcome.
	unsettled int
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
	}
}

func (f *facts) applyPosting(e *core.Event) {
	f.adjust(e.Account, -e.Amount)
	f.adjust(e.Account2, e.Amount)
	if e.Account.Kind() == core.KindFunding {
		f.initial += e.Amount
	}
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
