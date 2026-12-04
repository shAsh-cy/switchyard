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
