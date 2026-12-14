package api

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Reconciler is the runtime.RecoveryHook that brings the read model up to
// date with an actor's storage each time the actor recovers: at start, and
// after a failure rebuilt it (docs/adr/0021-repair-read-model-on-recovery.md).
// The Projector writes the read model from observations, which are lost
// when the process stops with observations still queued, and which never
// exist for a commit whose outcome was unknown (ADR 0013). The actors'
// storage is the record of truth, so on recovery the Reconciler replays
// what the read model lacks:
//
//   - for a bank, every journal record after the bank's journal mark, as
//     the Projector would have applied its posting; the read model skips a
//     posting it already holds, and the mark moves to the last record with
//     the last write;
//   - for the switch, the current state of every stored payment whose
//     trail may still grow (RepairModel.UnsettledPayments), appended as a
//     transition with cause "recover" when it is not already the
//     payment's last one, with the outcome once the state has decided it
//     (core.SwitchState.Status is terminal, as at CREDIT_POSTED); and the
//     outcome alone when the last transition is already the switch's
//     state but the outcome it decides is missing. The outcome is the one
//     the Projector recorded, if it recorded one: a decided status never
//     changes (I5).
//
// It first waits for the Projector to apply everything observed before
// the recovery, so that replayed postings follow the observed ones of the
// same accounts. The recovering actor handles no input meanwhile, so its
// storage does not change during the comparison. Its writes happen only
// on recovery, never per payment.
type Reconciler struct {
	model   RepairModel
	proj    Projection
	now     func() time.Time
	timeout time.Duration
}

// NewReconciler returns a Reconciler that repairs model after proj, the
// asynchronous writer of model, has caught up. now stamps replayed entries
// and transitions; timeout bounds each read-model statement.
func NewReconciler(model RepairModel, proj Projection, now func() time.Time, timeout time.Duration) *Reconciler {
	return &Reconciler{model: model, proj: proj, now: now, timeout: timeout}
}

// Recovered implements runtime.RecoveryHook. Actors other than banks and
// the switch hold nothing the read model shows.
func (r *Reconciler) Recovered(ctx context.Context, node core.NodeID, store core.Storage, actor core.Actor) error {
	var err error
	if node.IsBank() {
		err = r.repairJournal(ctx, node, store)
	} else if view, ok := actor.(core.SwitchView); ok && node == core.NodeSwitch {
		err = r.repairOutcomes(ctx, view)
	}
	if err != nil {
		return fmt.Errorf("api: reconcile read model with %s: %w", node, err)
	}
	return nil
}

// repairJournal replays the bank's journal records after its mark.
func (r *Reconciler) repairJournal(ctx context.Context, bank core.NodeID, store core.Storage) error {
	if err := r.proj.Sync(ctx); err != nil {
		return err
	}
	rctx, cancel := context.WithTimeout(ctx, r.timeout)
	mark, err := r.model.JournalMark(rctx, bank)
	cancel()
	if err != nil {
		return err
	}
	j := &journalReplay{r: r, mark: mark, last: mark, at: r.now(), payers: newPayerBook(r.model),
		known: map[core.AccountID]bool{}}
	err = store.Journal(func(seq uint64, rec []byte) error { return j.record(ctx, seq, rec) })
	if err != nil || j.last == mark {
		return err
	}
	j.changes = append(j.changes, JournalMarkChange(bank, j.last))
	return j.flush(ctx)
}

// journalReplay walks one bank's journal. Records up to the mark only
// teach it the payer of each reserve, which a later commit is attributed
// to.
type journalReplay struct {
	r       *Reconciler
	mark    uint64
	last    uint64
	at      time.Time
	payers  *payerBook
	known   map[core.AccountID]bool
	changes []Change
}

func (j *journalReplay) record(ctx context.Context, seq uint64, rec []byte) error {
	var lr ledger.Record
	if err := ledger.DecodeRecord(rec, &lr); err != nil {
		return fmt.Errorf("journal record %d: %w", seq, err)
	}
	p := &lr.Posting
	e := core.Event{Kind: core.EvPosting, Txn: p.Txn, Msg: p.Kind, Amount: p.Amount, Account: p.From, Account2: p.To}
	c, ok, err := posting(ctx, j.payers, &e, j.at)
	if seq <= j.mark {
		return nil
	}
	j.last = seq
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	// A commit whose payment the API never stored has no account to
	// attribute it to, as for the Projector.
	if err != nil || !ok {
		return nil
	}
	j.changes = append(j.changes, c)
	if len(j.changes) < DefaultProjectorBatch {
		return nil
	}
	return j.flush(ctx)
}

// flush applies the collected changes to the accounts the read model
// knows. A posting of an expired sandbox's account is dropped, as its
// rows were deleted on purpose.
func (j *journalReplay) flush(ctx context.Context) error {
	var unknown []core.AccountID
	for i := range j.changes {
		c := &j.changes[i]
		if _, seen := j.known[c.Account]; c.Kind == ChangeDelta && !seen {
			j.known[c.Account] = false
			unknown = append(unknown, c.Account)
		}
	}
	if len(unknown) > 0 {
		kctx, cancel := context.WithTimeout(ctx, j.r.timeout)
		known, err := j.r.model.KnownAccounts(kctx, unknown)
		cancel()
		if err != nil {
			return err
		}
		for _, a := range known {
			j.known[a] = true
		}
	}
	keep := j.changes[:0]
	for _, c := range j.changes {
		if c.Kind != ChangeDelta || j.known[c.Account] {
			keep = append(keep, c)
		}
	}
	j.changes = keep[:0]
	return j.r.apply(ctx, keep)
}

// repairOutcomes brings every stored payment whose trail may still grow
// to the switch's state.
func (r *Reconciler) repairOutcomes(ctx context.Context, view core.SwitchView) error {
	if err := r.proj.Sync(ctx); err != nil {
		return err
	}
	rctx, cancel := context.WithTimeout(ctx, r.timeout)
	unsettled, err := r.model.UnsettledPayments(rctx)
	cancel()
	if err != nil || len(unsettled) == 0 {
		return err
	}
	at, cause := r.now(), runtime.Cause{Kind: runtime.CauseRecover}.String()
	var changes []Change
	view.Txns(func(txn core.TxnID, st core.SwitchState) {
		u, ok := unsettled[txn]
		switch {
		case !ok || st == core.SwitchNone:
		case st != u.Last:
			changes = appendSwitchState(changes, txn, runtime.Transition{State: st, At: at, Cause: cause})
		case st.Status().Terminal() && !u.HasOutcome:
			changes = append(changes, OutcomeChange(txn, st.Status()))
		}
	})
	return r.apply(ctx, changes)
}

func (r *Reconciler) apply(ctx context.Context, changes []Change) error {
	if len(changes) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	return r.model.Apply(ctx, changes)
}
