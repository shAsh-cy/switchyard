// Package bank implements the bank actor: a double-entry ledger with an
// inbox, a debit-side and a credit-side state machine per transaction, and
// tombstones (docs/PROTOCOL.md §5).
//
// Every step reads in-memory state, decides, stages the state change, the
// ledger posting, and the inbox record into one core.Batch, commits it with a
// single Storage.Update, and only then observes events and sends the reply.
//
// # Persisted encodings
//
// The ledger owns SpaceAccount and the SpaceMeta key ledger.HeadID (see
// package ledger). The bank adds, all integers little-endian:
//
// Transaction record (key SpaceTxn, ID = TxnID), 40 bytes:
//
//	offset 0   uint8   record version, 1
//	offset 1   uint8   debit state (core.DebitState)
//	offset 2   uint8   credit state (core.CreditState)
//	offset 3   uint8   reason recorded with a DEBIT_DECLINED state
//	offset 4   uint8   reason recorded with a CREDIT_DECLINED state
//	offset 5   3 bytes zero
//	offset 8   int64   debit amount (the reserved amount)
//	offset 16  int64   credit amount
//	offset 24  uint64  payer account
//	offset 32  uint64  payee account
//
// Inbox record (key SpaceInbox, ID = request MsgID): the core.EncodedSize
// encoding of the sealed reply (core.Message.AppendBinary). Its To field is
// the sender of the request.
//
// # Retention
//
// With a retention window (core.Config.Retention), a transaction record
// whose debit side is not RESERVED can no longer change its ledger effect.
// Once no switch request about it has arrived for the window, the bank
// deletes it together with its inbox records (docs/adr/0023). Accounts,
// balances, and the journal are never pruned.
package bank

import (
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// TxnRecordSize is the size of an encoded transaction record.
const TxnRecordSize = 40

const txnRecordVersion = 1

// ErrNotBank reports an environment whose node is not a bank node.
var ErrNotBank = errors.New("bank: node is not a bank")

// txnRec is a bank's per-transaction state, both sides.
type txnRec struct {
	debitAmount  core.Paise
	creditAmount core.Paise
	payer        core.AccountID
	payee        core.AccountID
	debit        core.DebitState
	credit       core.CreditState
	debitReason  core.Reason
	creditReason core.Reason
}

// Bank is the bank actor. It implements core.Actor and core.BankView.
type Bank struct {
	env    core.Env
	ledger *ledger.Ledger
	txns   map[core.TxnID]txnRec
	inbox  map[core.MsgID]core.Message
	ret    core.Retention[core.TxnID]
	// Scratch values reused by every step so that the hot path does not
	// allocate.
	batch  core.Batch
	buf    []byte
	reply  core.Message
	ev     core.Event
	next   txnRec
	pruned []core.TxnID
}

// New constructs a bank for env. Call Recover before use.
func New(env core.Env) (*Bank, error) {
	if !env.Node.IsBank() {
		return nil, fmt.Errorf("bank: node %d: %w", env.Node, ErrNotBank)
	}
	return &Bank{env: env, buf: make([]byte, 0, core.EncodedSize)}, nil
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor. It rebuilds the ledger, the transaction
// table, and the inbox from storage. On empty storage it posts the opening
// balances of the bank's genesis accounts in one commit.
func (b *Bank) Recover() error {
	b.ledger = ledger.New(b.env.Node)
	b.txns = make(map[core.TxnID]txnRec)
	b.inbox = make(map[core.MsgID]core.Message)
	b.ret = core.NewRetention[core.TxnID](b.env.Config.Retention, b.env.Mut)
	keys := 0
	err := b.env.Store.Load(func(k core.Key, v []byte) error {
		keys++
		return b.restore(k, v)
	})
	if err != nil {
		return fmt.Errorf("bank %s: recover: %w", b.env.Node, err)
	}
	if keys == 0 {
		return b.postGenesis()
	}
	b.ret.Reserve(len(b.txns))
	for _, id := range ordered.Keys(b.txns) {
		if r := b.txns[id]; settled(&r) {
			b.ret.Settle(id, b.env.Clock)
		}
	}
	return nil
}

// settled reports whether r can no longer change the ledger: it has a side
// and its debit side does not hold a reservation.
func settled(r *txnRec) bool {
	return r.debit != core.DebitReserved && (r.debit != core.DebitNone || r.credit != core.CreditNone)
}

func (b *Bank) restore(k core.Key, v []byte) error {
	if ok, err := b.ledger.Restore(k, v); ok {
		return err
	}
	switch k.Space {
	case core.SpaceTxn:
		rec, err := decodeTxn(v)
		if err != nil {
			return fmt.Errorf("txn %d: %w", k.ID, err)
		}
		b.txns[core.TxnID(k.ID)] = rec
		return nil
	case core.SpaceInbox:
		var m core.Message
		if err := core.DecodeMessage(v, &m); err != nil {
			return fmt.Errorf("inbox %d: %w", k.ID, err)
		}
		b.inbox[core.MsgID(k.ID)] = m
		return nil
	case core.SpaceMeta, core.SpaceAccount, core.SpaceOutbox, core.SpaceIdem:
	}
	return fmt.Errorf("unexpected key space %d: %w", k.Space, core.ErrCorrupt)
}

// postGenesis opens the bank's own genesis accounts and posts their opening
// balances from the funding account.
func (b *Bank) postGenesis() error {
	b.batch.Reset()
	funding := core.NewAccountID(b.env.Node, core.AcctFunding)
	for _, spec := range b.env.Genesis.Accounts {
		if spec.ID.Bank() != b.env.Node {
			continue
		}
		if err := b.ledger.Open(spec.ID, 0, spec.Opening, &b.batch); err != nil {
			return fmt.Errorf("bank %s: genesis: %w", b.env.Node, err)
		}
		if spec.Opening == 0 {
			continue
		}
		p := ledger.Posting{From: funding, To: spec.ID, Amount: spec.Opening, Kind: core.MsgNone}
		if err := b.ledger.Post(p, &b.batch); err != nil {
			return fmt.Errorf("bank %s: genesis: %w", b.env.Node, err)
		}
		b.stagePosting(&p)
	}
	if b.batch.Len() == 0 {
		return nil
	}
	if err := b.env.Store.Update(&b.batch); err != nil {
		return fmt.Errorf("bank %s: genesis commit: %w", b.env.Node, err)
	}
	return nil
}

// Handle implements core.Actor.
func (b *Bank) Handle(m *core.Message) error {
	if b.env.Auth.Verify(m) != nil {
		b.ignore(m)
		return nil
	}
	switch m.Kind {
	case core.MsgDebitReserve:
		return b.request(m, (*Bank).reserve)
	case core.MsgDebitCommit:
		return b.request(m, (*Bank).commit)
	case core.MsgDebitVoid:
		return b.request(m, (*Bank).void)
	case core.MsgCredit:
		return b.request(m, (*Bank).credit)
	case core.MsgCreditCancel:
		return b.request(m, (*Bank).cancel)
	case core.MsgOpenAccount:
		return b.open(m)
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply,
		core.MsgPay, core.MsgStatus, core.MsgStatusReply,
		core.MsgReserveReply, core.MsgCommitReply, core.MsgVoidReply,
		core.MsgCreditReply, core.MsgCancelReply, core.MsgOpenReply:
	}
	b.ignore(m)
	return nil
}

// Fire implements core.Actor. The only timer a bank arms is TimerPrune;
// every other timer is stale, and a deadline is observed as ignored
// (core.TimerKind.IsDeadline).
func (b *Bank) Fire(t core.Timer) error {
	if t.Kind == core.TimerPrune {
		return b.prune()
	}
	if t.Kind.IsDeadline() {
		b.ev = core.IgnoredTimer(b.env.Node, t)
		b.env.Observer.Observe(&b.ev)
	}
	return nil
}

// requestSteps are the steps whose requests a bank records in its inbox.
var requestSteps = [...]core.Step{
	core.StepReserve, core.StepCredit, core.StepCommit, core.StepVoid, core.StepCancel,
}

// prune deletes every settled transaction record whose retention window has
// passed, with its inbox records, in one commit, and then prunes the store.
func (b *Bank) prune() error {
	var err error
	b.pruned, err = b.ret.Sweep(&b.env, &b.batch, b.pruned, b.stagePrune, b.forget)
	if err != nil {
		return fmt.Errorf("bank %s: prune: %w", b.env.Node, err)
	}
	return nil
}

// stagePrune stages the deletion of transaction id and its inbox records.
func (b *Bank) stagePrune(id core.TxnID, batch *core.Batch) {
	r := b.txns[id]
	batch.Delete(core.Key{Space: core.SpaceTxn, ID: uint64(id)})
	for _, step := range requestSteps {
		if msg := core.MsgIDFor(id, step); b.hasInbox(msg) {
			batch.Delete(core.Key{Space: core.SpaceInbox, ID: uint64(msg)})
		}
	}
	b.ev = core.Event{Kind: core.EvPrune, Node: b.env.Node, Txn: id, StateFrom: r.debit.Code(), StateTo: r.credit.Code()}
	batch.Emit(&b.ev)
}

// forget drops a pruned transaction from memory.
func (b *Bank) forget(id core.TxnID) {
	delete(b.txns, id)
	for _, step := range requestSteps {
		delete(b.inbox, core.MsgIDFor(id, step))
	}
}

func (b *Bank) hasInbox(id core.MsgID) bool {
	_, ok := b.inbox[id]
	return ok
}

// Balances implements core.BankView.
func (b *Bank) Balances(visit func(core.AccountID, core.Paise)) { b.ledger.Balances(visit) }

// Txns implements core.BankView. The amount is the reserved amount when the
// bank has a debit side for the transaction, else the credit amount.
func (b *Bank) Txns(visit func(core.TxnID, core.DebitState, core.CreditState, core.Paise)) {
	for _, id := range ordered.Keys(b.txns) {
		r := b.txns[id]
		amount := r.creditAmount
		if r.debit != core.DebitNone {
			amount = r.debitAmount
		}
		visit(id, r.debit, r.credit, amount)
	}
}

// outcome is the decision of one state-table cell.
type outcome struct {
	posting ledger.Posting // Amount 0 means no posting
	amount  core.Paise     // reply amount
	result  core.Result
	reason  core.Reason
	ignore  bool
}

var ignored = outcome{ignore: true}

func answer(r core.Result, why core.Reason, amount core.Paise) outcome {
	return outcome{result: r, reason: why, amount: amount}
}

// decider applies one request kind's column of the state table to rec.
type decider func(b *Bank, m *core.Message, rec *txnRec) outcome

// request runs one switch request through the inbox and the state table.
// Mutation M01 skips the inbox replay here, leaving duplicates to the state
// table. Mutation M12 skips the inbox for a DebitReserve or Credit and
// decides it from an empty record, so neither the inbox nor the state table
// refuses a second one.
func (b *Bank) request(m *core.Message, decide decider) error {
	if m.From != core.NodeSwitch {
		b.ignore(m)
		return nil
	}
	b.ret.Touch(m.Txn, b.env.Clock)
	old := b.txns[m.Txn]
	if b.env.Mut.Has(mutation.M12) {
		// DebitReserve and Credit open their side of a transaction, so
		// they are decided as new requests, without the inbox.
		if forget(m.Kind, &old) {
			return b.decide(m, &old, decide)
		}
	}
	if !b.env.Mut.Has(mutation.M01) {
		if b.replay(m) {
			return nil
		}
	}
	return b.decide(m, &old, decide)
}

// forget clears the side of old that a request of kind k opens and reports
// whether k opens one. Only mutation M12 calls it.
func forget(k core.MsgKind, old *txnRec) bool {
	switch k {
	case core.MsgDebitReserve:
		old.debit = core.DebitNone
		return true
	case core.MsgCredit:
		old.credit = core.CreditNone
		return true
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply,
		core.MsgPay, core.MsgStatus, core.MsgStatusReply,
		core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCreditCancel, core.MsgOpenAccount,
		core.MsgReserveReply, core.MsgCommitReply, core.MsgVoidReply,
		core.MsgCreditReply, core.MsgCancelReply, core.MsgOpenReply:
	}
	return false
}

// decide applies the state table to a request that the inbox did not
// answer and commits the outcome.
func (b *Bank) decide(m *core.Message, old *txnRec, decide decider) error {
	b.next = *old
	o := decide(b, m, &b.next)
	if o.ignore {
		b.ignore(m)
		return nil
	}
	return b.commitStep(m, old, &b.next, &o)
}

// replay re-sends the recorded reply of a request that was already applied.
func (b *Bank) replay(m *core.Message) bool {
	r, ok := b.inbox[m.ID]
	if !ok || r.To != m.From {
		return false
	}
	b.reply = r
	b.env.Net.Send(&b.reply)
	return true
}

// commitStep writes the posting, the new transaction state, and the inbox
// record in one Update, then observes and replies. Mutation M06 sends the
// reply before the Update here.
func (b *Bank) commitStep(m *core.Message, old, next *txnRec, o *outcome) error {
	b.batch.Reset()
	if o.posting.Amount != 0 {
		if err := b.ledger.Post(o.posting, &b.batch); err != nil {
			return fmt.Errorf("bank %s: txn %d: %w", b.env.Node, m.Txn, err)
		}
	}
	if *next != *old {
		b.buf = appendTxn(b.buf[:0], next)
		b.batch.Put(core.Key{Space: core.SpaceTxn, ID: uint64(m.Txn)}, b.buf)
	}
	b.makeReply(m, o)
	b.buf = b.reply.AppendBinary(b.buf[:0])
	b.batch.Put(core.Key{Space: core.SpaceInbox, ID: uint64(m.ID)}, b.buf)
	if o.posting.Amount != 0 {
		b.stagePosting(&o.posting)
	}
	b.stageTransitions(m.Txn, old, next)
	if b.env.Mut.Has(mutation.M06) {
		// The reply is decided, so send it while the commit is written.
		b.env.Net.Send(&b.reply)
		return b.save(m, next)
	}
	if err := b.save(m, next); err != nil {
		return err
	}
	b.env.Net.Send(&b.reply)
	return nil
}

// save commits the staged batch and then applies it to the in-memory state.
func (b *Bank) save(m *core.Message, next *txnRec) error {
	if err := b.env.Store.Update(&b.batch); err != nil {
		return fmt.Errorf("bank %s: commit txn %d: %w", b.env.Node, m.Txn, err)
	}
	b.txns[m.Txn] = *next
	b.inbox[m.ID] = b.reply
	if settled(next) {
		b.ret.Settle(m.Txn, b.env.Clock)
	}
	return nil
}

func replyKind(k core.MsgKind) core.MsgKind {
	switch k {
	case core.MsgDebitReserve:
		return core.MsgReserveReply
	case core.MsgDebitCommit:
		return core.MsgCommitReply
	case core.MsgDebitVoid:
		return core.MsgVoidReply
	case core.MsgCredit:
		return core.MsgCreditReply
	case core.MsgCreditCancel:
		return core.MsgCancelReply
	case core.MsgOpenAccount:
		return core.MsgOpenReply
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply,
		core.MsgPay, core.MsgStatus, core.MsgStatusReply,
		core.MsgReserveReply, core.MsgCommitReply, core.MsgVoidReply,
		core.MsgCreditReply, core.MsgCancelReply, core.MsgOpenReply:
	}
	return core.MsgNone
}

func (b *Bank) makeReply(m *core.Message, o *outcome) {
	b.reply = core.Message{
		ID:     m.ID,
		Txn:    m.Txn,
		Kind:   replyKind(m.Kind),
		From:   b.env.Node,
		To:     m.From,
		Amount: o.amount,
		Result: o.result,
		Reason: o.reason,
	}
	b.env.Auth.Seal(&b.reply)
}

// stagePosting stages the posting's event in the current batch, so it is
// observed exactly when the batch becomes durable.
func (b *Bank) stagePosting(p *ledger.Posting) {
	b.ev = core.Event{
		Kind:     core.EvPosting,
		Node:     b.env.Node,
		Txn:      p.Txn,
		Msg:      p.Kind,
		Amount:   p.Amount,
		Account:  p.From,
		Account2: p.To,
	}
	b.batch.Emit(&b.ev)
}

func (b *Bank) stageTransitions(txn core.TxnID, old, next *txnRec) {
	if old.debit != next.debit {
		b.stageTransition(txn, old.debit.Code(), next.debit.Code())
	}
	if old.credit != next.credit {
		b.stageTransition(txn, old.credit.Code(), next.credit.Code())
	}
}

func (b *Bank) stageTransition(txn core.TxnID, from, to core.StateCode) {
	b.ev = core.Event{Kind: core.EvTransition, Node: b.env.Node, Txn: txn, StateFrom: from, StateTo: to}
	b.batch.Emit(&b.ev)
}

func (b *Bank) ignore(m *core.Message) {
	b.ev = core.IgnoredMessage(b.env.Node, m)
	b.env.Observer.Observe(&b.ev)
}

func appendTxn(dst []byte, r *txnRec) []byte {
	dst = append(dst, txnRecordVersion, byte(r.debit), byte(r.credit),
		byte(r.debitReason), byte(r.creditReason), 0, 0, 0)
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.debitAmount))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.creditAmount))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.payer))
	return binary.LittleEndian.AppendUint64(dst, uint64(r.payee))
}

func decodeTxn(v []byte) (txnRec, error) {
	if len(v) != TxnRecordSize || v[0] != txnRecordVersion || v[5] != 0 || v[6] != 0 || v[7] != 0 {
		return txnRec{}, core.ErrCorrupt
	}
	le := binary.LittleEndian
	return txnRec{
		debit:        core.DebitState(v[1]),
		credit:       core.CreditState(v[2]),
		debitReason:  core.Reason(v[3]),
		creditReason: core.Reason(v[4]),
		debitAmount:  core.Paise(le.Uint64(v[8:])),
		creditAmount: core.Paise(le.Uint64(v[16:])),
		payer:        core.AccountID(le.Uint64(v[24:])),
		payee:        core.AccountID(le.Uint64(v[32:])),
	}, nil
}
