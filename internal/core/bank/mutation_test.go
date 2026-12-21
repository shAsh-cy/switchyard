//go:build mutation

package bank_test

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// mutated returns a fixture whose bank runs with mutation id enabled.
func mutated(t *testing.T, id mutation.ID) *fixture {
	t.Helper()
	set, err := mutation.New(id)
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t)
	f.rig.Env.Mut = set
	f.restart()
	f.rig.Reset()
	return f
}

func postings(events []core.Event) int {
	n := 0
	for _, e := range events {
		if e.Kind == core.EvPosting {
			n++
		}
	}
	return n
}

// TestM01SkipsReplay shows that a duplicated request, same msg_id, is decided
// again by the state table instead of replayed from the inbox: it commits
// again, but the state table still refuses a second posting.
func TestM01SkipsReplay(t *testing.T) {
	for _, k := range []core.MsgKind{core.MsgDebitReserve, core.MsgCredit, core.MsgDebitVoid} {
		f := mutated(t, mutation.M01)
		m := req(k, core.MsgIDFor(txn, stepOf(k)))
		f.send(m)
		updates := f.rig.Store.Updates
		f.send(m)
		if f.rig.Store.Updates == updates {
			t.Fatalf("%s twice: the duplicate was replayed from the inbox", k)
		}
		if got := postings(f.rig.Obs.Take()); got > 1 {
			t.Fatalf("%s twice: %d postings, want at most 1", k, got)
		}
		sent := f.rig.Net.Take()
		if len(sent) != 2 || sent[0].Result != sent[1].Result {
			t.Fatalf("%s twice: replies %+v, want two equal replies", k, sent)
		}
	}
}

// TestM01RepliesEqualInboxReplies is the unit-level reason M01 is not
// detected (ADR 0017): for every sequence of up to four switch requests of
// one transaction, each step's request with its own fixed msg_id, and for
// payers and payees that succeed or are refused, a bank without the inbox
// replay sends exactly the messages, and posts exactly the postings, that a
// bank with it sends. The state table alone answers every duplicate the way
// the inbox would.
func TestM01RepliesEqualInboxReplies(t *testing.T) {
	kinds := []core.MsgKind{core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCredit, core.MsgCreditCancel}
	parties := [][2]core.AccountID{{payer, payee}, {poor, payee}, {payer, foreign}, {poor, foreign}}
	const maxLen = 4
	var seqs [][]core.MsgKind
	var grow func(prefix []core.MsgKind)
	grow = func(prefix []core.MsgKind) {
		if len(prefix) > 0 {
			seqs = append(seqs, prefix)
		}
		if len(prefix) == maxLen {
			return
		}
		for _, k := range kinds {
			grow(append(append([]core.MsgKind(nil), prefix...), k))
		}
	}
	grow(nil)
	for _, p := range parties {
		for _, seq := range seqs {
			plain, m01 := newFixture(t), mutated(t, mutation.M01)
			plain.rig.Reset()
			for _, k := range seq {
				m := req(k, core.MsgIDFor(txn, stepOf(k)))
				m.Payer, m.Payee = p[0], p[1]
				plain.send(m)
				m01.send(m)
				a, b := plain.rig.Net.Take(), m01.rig.Net.Take()
				pa, pb := postings(plain.rig.Obs.Take()), postings(m01.rig.Obs.Take())
				if len(a) != len(b) || pa != pb {
					t.Fatalf("%v %v: %d and %d replies, %d and %d postings", p, seq, len(a), len(b), pa, pb)
				}
				for i := range a {
					if a[i] != b[i] {
						t.Fatalf("%v %v: reply %+v without the inbox, %+v with it", p, seq, b[i], a[i])
					}
				}
			}
		}
	}
}

// TestM01EquivalentAfterPrune checks the one place where the inbox could
// outlast the state table: a late duplicate that reaches a bank after it
// pruned the transaction. The prune deletes the record and its inbox
// records in one commit, so no state has the record gone and the inbox
// still holding the request; the duplicate then finds neither, and a bank
// with the replay answers it exactly as a bank without it (ADR 0017).
func TestM01EquivalentAfterPrune(t *testing.T) {
	kinds := []core.MsgKind{core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCredit, core.MsgCreditCancel}
	settling := [][]core.MsgKind{
		{core.MsgDebitReserve, core.MsgDebitCommit},
		{core.MsgDebitReserve, core.MsgDebitVoid},
		{core.MsgDebitVoid},
		{core.MsgCredit},
		{core.MsgCreditCancel},
		{core.MsgCredit, core.MsgCreditCancel},
	}
	for _, seq := range settling {
		for _, late := range kinds {
			plain, m01 := retained(t), retainedMutated(t, mutation.M01)
			for _, f := range []*fixture{plain, m01} {
				for _, k := range seq {
					f.send(req(k, core.MsgIDFor(txn, stepOf(k))))
				}
				f.at(int64(window/core.Second) + 1)
				f.fire()
				if f.keys(core.SpaceTxn) != 0 || f.keys(core.SpaceInbox) != 0 {
					t.Fatalf("%v: the prune left %d records and %d inbox entries", seq, f.keys(core.SpaceTxn), f.keys(core.SpaceInbox))
				}
				f.rig.Net.Take()
				f.rig.Obs.Take()
				f.send(req(late, core.MsgIDFor(txn, stepOf(late))))
			}
			a, b := plain.rig.Net.Take(), m01.rig.Net.Take()
			pa, pb := postings(plain.rig.Obs.Take()), postings(m01.rig.Obs.Take())
			if len(a) != len(b) || pa != pb {
				t.Fatalf("%v then late %s: %d and %d replies, %d and %d postings", seq, late, len(a), len(b), pa, pb)
			}
			for i := range a {
				if a[i] != b[i] {
					t.Fatalf("%v then late %s: reply %+v without the inbox, %+v with it", seq, late, b[i], a[i])
				}
			}
		}
	}
}

// retainedMutated returns a fixture whose bank prunes with a 10 s window
// and runs with mutation id enabled.
func retainedMutated(t *testing.T, id mutation.ID) *fixture {
	t.Helper()
	f := mutated(t, id)
	f.rig.Env.Config.Retention = window
	f.restart()
	f.rig.Reset()
	return f
}

// TestM12AppliesDuplicates shows that a duplicated DebitReserve or Credit,
// same msg_id, posts a second time.
func TestM12AppliesDuplicates(t *testing.T) {
	for _, k := range []core.MsgKind{core.MsgDebitReserve, core.MsgCredit} {
		f := mutated(t, mutation.M12)
		m := req(k, core.MsgIDFor(txn, stepOf(k)))
		f.send(m)
		f.send(m)
		if got := postings(f.rig.Obs.Take()); got != 2 {
			t.Fatalf("%s twice: %d postings, want 2", k, got)
		}
		if len(f.rig.Net.Take()) != 2 {
			t.Fatalf("%s twice: want two replies", k)
		}
	}
	// Other requests still go through the inbox.
	f := mutated(t, mutation.M12)
	void := req(core.MsgDebitVoid, core.MsgIDFor(txn, core.StepVoid))
	f.send(void)
	updates := f.rig.Store.Updates
	f.send(void)
	if f.rig.Store.Updates != updates {
		t.Fatal("a duplicate DebitVoid was not replayed from the inbox")
	}
}

// TestM03VoidLeavesNoTombstone shows that a void for an unseen transaction
// is answered without a tombstone, so a late reserve then holds money.
func TestM03VoidLeavesNoTombstone(t *testing.T) {
	f := mutated(t, mutation.M03)
	f.send(req(core.MsgDebitVoid, core.MsgIDFor(txn, core.StepVoid)))
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultVoided {
		t.Fatalf("void reply = %+v", sent)
	}
	if d, _ := f.state(); d != core.DebitNone {
		t.Fatalf("debit state %s, want none", d)
	}
	f.send(req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve)))
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultReserved {
		t.Fatalf("late reserve reply = %+v, want RESERVED", sent)
	}
	if got := f.balance(holds); got != amount {
		t.Fatalf("holds = %d, want %d", got, amount)
	}
}

// TestM05CancelLeavesNoTombstone shows that a cancel for an unseen
// transaction is answered without a tombstone, so a late credit is applied.
func TestM05CancelLeavesNoTombstone(t *testing.T) {
	f := mutated(t, mutation.M05)
	f.send(req(core.MsgCreditCancel, core.MsgIDFor(txn, core.StepCancel)))
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultCancelled {
		t.Fatalf("cancel reply = %+v", sent)
	}
	f.send(req(core.MsgCredit, core.MsgIDFor(txn, core.StepCredit)))
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultCredited {
		t.Fatalf("late credit reply = %+v, want CREDITED", sent)
	}
	if got := f.balance(payee); got != opening+amount {
		t.Fatalf("payee = %d, want %d", got, opening+amount)
	}
}

// TestM06RepliesBeforeCommit shows that the reply leaves even when the
// commit never becomes durable.
func TestM06RepliesBeforeCommit(t *testing.T) {
	f := mutated(t, mutation.M06)
	f.rig.Store.CrashNext(coretest.CrashBeforeApply)
	m := req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve))
	if err := f.b.Handle(&m); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("err = %v", err)
	}
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultReserved {
		t.Fatalf("sent %+v, want the RESERVED reply", sent)
	}
	f.restart()
	if d, _ := f.state(); d != core.DebitNone {
		t.Fatalf("after restart debit state %s, want none: the reserve was never durable", d)
	}
	if got := f.balance(holds); got != 0 {
		t.Fatalf("holds = %d, want 0", got)
	}
}

// TestM14IgnoresTenant shows that a reserve naming another tenant than the
// payer's is accepted.
func TestM14IgnoresTenant(t *testing.T) {
	f := mutated(t, mutation.M14)
	acct := core.NewAccountID(node, 40)
	f.send(core.Message{ID: 1, Kind: core.MsgOpenAccount, From: core.NodeClient, To: node, Payer: acct, Amount: 500, Tenant: 5})
	m := req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve))
	m.Payer, m.Tenant, m.Amount = acct, 6, 400
	f.send(m)
	sent := f.rig.Net.Take()
	if len(sent) != 2 || sent[1].Result != core.ResultReserved {
		t.Fatalf("replies = %+v, want RESERVED", sent)
	}
}

// TestM15AcceptsConflictingOpening shows that an OpenAccount with other
// terms for an existing account is answered OPENED.
func TestM15AcceptsConflictingOpening(t *testing.T) {
	f := mutated(t, mutation.M15)
	acct := core.NewAccountID(node, 40)
	open := core.Message{ID: 1, Kind: core.MsgOpenAccount, From: core.NodeClient, To: node, Payer: acct, Amount: 500, Tenant: 5}
	f.send(open)
	open.Amount = 900
	f.send(open)
	sent := f.rig.Net.Take()
	if len(sent) != 2 || sent[1].Result != core.ResultOpened {
		t.Fatalf("replies = %+v, want OPENED twice", sent)
	}
	if f.balance(acct) != 500 {
		t.Fatalf("balance = %d", f.balance(acct))
	}
}
