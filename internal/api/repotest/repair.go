package repotest

import (
	"context"
	"maps"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// testReplayedDelta applies every delta of ledgerDeltas twice, within one
// Apply and across two, as when the Reconciler replays a posting that the
// Projector already applied: each counts once.
func testReplayedDelta(t *testing.T, r Repo) {
	checkLedger(t, r, func(ctx context.Context) {
		var changes []api.Change
		for _, d := range ledgerDeltas {
			changes = append(changes, api.DeltaChange(acctA1, d), api.DeltaChange(acctA1, d))
		}
		must(t, r.Apply(ctx, changes))
		must(t, r.Apply(ctx, changes))
	})
	// The same transaction and step on another account is another entry.
	ctx := context.Background()
	must(t, r.Apply(ctx, []api.Change{api.DeltaChange(acctA2, ledgerDeltas[1])}))
	if b, err := Balance(ctx, r, acctA2); err != nil || b.Held != reserved {
		t.Fatalf("balance of another account = %+v, %v", b, err)
	}
}

func testJournalMarks(t *testing.T, r Repo) {
	ctx := context.Background()
	bank0, bank1 := core.BankNode(0), core.BankNode(1)
	if m, err := r.JournalMark(ctx, bank0); err != nil || m != 0 {
		t.Fatalf("mark before any = %d, %v", m, err)
	}
	must(t, r.Apply(ctx, []api.Change{api.JournalMarkChange(bank0, numB1), api.JournalMarkChange(bank1, numA1)}))
	must(t, r.Apply(ctx, []api.Change{api.JournalMarkChange(bank0, numD1)}))
	if m, err := r.JournalMark(ctx, bank0); err != nil || m != numD1 {
		t.Fatalf("mark of bank0 = %d, %v", m, err)
	}
	if m, err := r.JournalMark(ctx, bank1); err != nil || m != numA1 {
		t.Fatalf("mark of bank1 = %d, %v", m, err)
	}
}

// testDeltaOfUnknownAccount applies deltas to an account no sandbox
// holds, and to one whose sandbox expired: neither gets a balance or an
// entry.
func testDeltaOfUnknownAccount(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	unknown := core.NewAccountID(noBank, noNumber)
	_, err := r.DeleteExpired(ctx, t0.Add(time.Hour))
	must(t, err)
	for _, a := range []core.AccountID{unknown, acctA1} {
		must(t, r.Apply(ctx, []api.Change{api.DeltaChange(a, ledgerDeltas[0])}))
		if b, err := Balance(ctx, r, a); err != nil || b != (api.Balance{}) {
			t.Fatalf("balance of %x = %+v, %v", uint64(a), b, err)
		}
		if es, err := Entries(ctx, r, a, 0, 10); err != nil || len(es) != 0 {
			t.Fatalf("entries of %x = %+v, %v", uint64(a), es, err)
		}
	}
}

// testUnsettledPayments maps payments without an outcome, and payments
// whose outcome is decided but whose last transition is not terminal, to
// the state of their last transition and whether the outcome is held. A
// payment whose terminal transition landed without its outcome is
// unsettled.
func testUnsettledPayments(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	fresh, moving, settled := payment(smallTxn, tenantA), payment(bigTxn, tenantA), payment(payTxn, tenantA)
	decided, lost := payment(earlyTxn, tenantA), payment(noTxn+1, tenantA)
	for _, p := range []api.Payment{fresh, moving, settled, decided, lost} {
		must(t, CreatePayment(ctx, r, p))
	}
	at := func(st core.SwitchState) runtime.Transition { return runtime.Transition{State: st, At: t0} }
	must(t, r.Apply(ctx, []api.Change{
		api.TransitionChange(moving.ID, at(core.SwitchInitiated)),
		api.TransitionChange(moving.ID, at(core.SwitchDebitReserved)),
		api.TransitionChange(settled.ID, at(core.SwitchFailed)),
		api.OutcomeChange(settled.ID, core.StatusFailed),
		api.TransitionChange(decided.ID, at(core.SwitchCreditPosted)),
		api.OutcomeChange(decided.ID, core.StatusCompleted),
		api.TransitionChange(lost.ID, at(core.SwitchReversed)),
		// A payment the API never stored is not one of its payments.
		api.TransitionChange(noTxn, at(core.SwitchInitiated)),
	}))
	got, err := r.UnsettledPayments(ctx)
	must(t, err)
	want := map[core.TxnID]api.Unsettled{fresh.ID: {Last: core.SwitchNone}, moving.ID: {Last: core.SwitchDebitReserved},
		decided.ID: {Last: core.SwitchCreditPosted, HasOutcome: true}, lost.ID: {Last: core.SwitchReversed}}
	if !maps.Equal(got, want) {
		t.Fatalf("unsettled = %v, want %v", got, want)
	}
}
