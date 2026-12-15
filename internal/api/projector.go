package api

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// DefaultProjectorBacklog is the number of observations a Projector
// queues before Record waits for the writer.
const DefaultProjectorBacklog = 4096

// DefaultProjectorBatch is the most observations a Projector writes with
// one ReadModel.Apply.
const DefaultProjectorBatch = 256

// DefaultProjectorDelay is the longest an observation waits in a Projector
// before it is written when no reader calls Sync.
const DefaultProjectorDelay = 100 * time.Millisecond

// Projector is the runtime Sink that keeps the API's read model: account
// balances and ledger entries from postings, switch transitions, and the
// terminal status of each payment, taken from the switch's first
// transition that decides it.
//
// The API also queues each payment's row with Store, so that the row
// rides the same write as the payment's first observations instead of a
// write of its own.
//
// Record only queues the observation, so a slow read-model store does not
// stall the actors' loops. One writer goroutine, Run, collects queued
// observations and applies them in order with one write as soon as a
// reader calls Sync, the batch is full, or the oldest has waited the
// Projector's delay. A reader that must see an observation it learned of
// elsewhere, for example from the runtime's tracker, calls Sync first.
// Holding observations until someone reads them lets one write cover all of
// a payment's steps instead of one write per step. An actor waits in Record
// only
// while the backlog is full, that is when the store has fallen
// DefaultProjectorBacklog observations behind; each write is bounded by the
// Projector's timeout.
//
// If a batch fails it is retried one observation at a time, and an
// observation whose changes still fail is logged and skipped: the changes
// of one observation, such as a transition and the outcome it decides,
// are applied together or not at all. Observations still queued when the
// process stops are lost, as are the events of a commit whose outcome was
// unknown (ADR 0013). The actors' storage is the record of truth: the
// Reconciler replays what the read model lacks from it whenever an actor
// recovers, at the next start or after the failure that made the outcome
// unknown.
type Projector struct {
	model   ReadModel
	log     *slog.Logger
	timeout time.Duration
	delay   time.Duration
	queue   chan entry
	stopped chan struct{}
	// syncing counts Sync calls waiting for the writer, and wake tells the
	// writer that one started waiting.
	syncing atomic.Int32
	wake    chan struct{}
	payers  *payerBook

	// enq orders sends into queue with queued, the number sent so far.
	enq    sync.Mutex
	queued uint64
	// prog guards applied, the number of observations applied, and
	// progress, closed and replaced after each batch.
	prog     sync.Mutex
	applied  uint64
	progress chan struct{}
}

// entry is one queued item: an observation, or a payment row from Store
// with the channel that receives the result of its write.
type entry struct {
	obs     runtime.Observation
	payment *Payment
	done    chan<- error
}

// ErrProjectorStopped reports that the Projector's writer has stopped.
var ErrProjectorStopped = errors.New("api: read model projector stopped")

// ProjectorOption configures a Projector.
type ProjectorOption func(*Projector)

// WithProjectorDelay sets how long an observation may wait before it is
// written when no reader calls Sync. Zero writes every batch at once.
func WithProjectorDelay(d time.Duration) ProjectorOption {
	return func(p *Projector) { p.delay = d }
}

// NewProjector returns a Projector writing to model, bounding each write
// by timeout. It applies nothing until Run is started.
func NewProjector(model ReadModel, log *slog.Logger, timeout time.Duration, opts ...ProjectorOption) *Projector {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	p := &Projector{
		model: model, log: log, timeout: timeout, delay: DefaultProjectorDelay,
		queue:    make(chan entry, DefaultProjectorBacklog),
		stopped:  make(chan struct{}),
		wake:     make(chan struct{}, 1),
		payers:   newPayerBook(model),
		progress: make(chan struct{}),
	}
	for _, o := range opts {
		o(p)
	}
	return p
}

// Record implements runtime.Sink. It queues o, waiting while the backlog is
// full, and drops o once Run has returned.
func (p *Projector) Record(o *runtime.Observation) {
	p.enq.Lock()
	defer p.enq.Unlock()
	select {
	case p.queue <- entry{obs: *o}:
		p.queued++
	case <-p.stopped:
	}
}

// Store queues the row of payment pay, to be written in order with the
// observations, unless a payment with its ID exists (ChangePayment), and
// sends the result of that write on done, which must have room for one
// value. A Sync that starts after Store returns waits for the write. It
// sends ErrProjectorStopped at once if Run has returned.
func (p *Projector) Store(pay *Payment, done chan<- error) {
	p.enq.Lock()
	defer p.enq.Unlock()
	select {
	case <-p.stopped:
		// A full select below could still pick the queue.
		done <- ErrProjectorStopped
		return
	default:
	}
	select {
	case p.queue <- entry{payment: pay, done: done}:
		p.queued++
	case <-p.stopped:
		done <- ErrProjectorStopped
	}
}

// Sync waits until every observation recorded before the call has been
// applied to the read model, so a client that learned of an
// event from the protocol can read it back. It returns ctx's error if ctx
// ends first and ErrProjectorStopped if Run has returned. While the backlog
// is full it first waits, like Record, for the writer to free a slot.
func (p *Projector) Sync(ctx context.Context) error {
	p.enq.Lock()
	target := p.queued
	p.enq.Unlock()
	p.syncing.Add(1)
	defer p.syncing.Add(-1)
	select {
	case p.wake <- struct{}{}:
	default:
	}
	for {
		p.prog.Lock()
		done, progress := p.applied >= target, p.progress
		p.prog.Unlock()
		if done {
			return nil
		}
		select {
		case <-progress:
		case <-p.stopped:
			return ErrProjectorStopped
		case <-ctx.Done():
			return fmt.Errorf("api: read model sync: %w", ctx.Err())
		}
	}
}

// Run applies queued observations in order until ctx ends. Start it once.
// It collects observations into a batch of up to DefaultProjectorBatch
// (see collect) and writes each batch with one Apply, so the read model
// keeps up with many actors at the cost of one durable write per batch
// rather than one per observation.
func (p *Projector) Run(ctx context.Context) {
	defer close(p.stopped)
	batch := make([]entry, 0, DefaultProjectorBatch)
	w := batchWrite{changes: make([]Change, 0, DefaultProjectorBatch), ends: make([]int, 0, DefaultProjectorBatch)}
	timer := time.NewTimer(p.delay)
	timer.Stop()
	for {
		select {
		case o := <-p.queue:
			var ok bool
			if batch, ok = p.collect(ctx, append(batch[:0], o), timer); !ok {
				return
			}
			p.applyBatch(batch, &w)
			p.advance(len(batch))
		case <-ctx.Done():
			return
		}
	}
}

// collect adds queued observations to batch until it is full, a Sync is
// waiting, or the delay has passed since the first one. It returns false
// if ctx ends first.
func (p *Projector) collect(ctx context.Context, batch []entry, timer *time.Timer) ([]entry, bool) {
	timer.Reset(p.delay)
	defer timer.Stop()
	for {
		batch = p.drain(batch)
		if len(batch) >= DefaultProjectorBatch || p.delay <= 0 || p.syncing.Load() > 0 {
			return batch, true
		}
		select {
		case o := <-p.queue:
			batch = append(batch, o)
		case <-p.wake:
		case <-timer.C:
			return p.drain(batch), true
		case <-ctx.Done():
			return batch, false
		}
	}
}

// drain appends observations already queued, without waiting, until the
// batch is full.
func (p *Projector) drain(batch []entry) []entry {
	for len(batch) < DefaultProjectorBatch {
		select {
		case o := <-p.queue:
			batch = append(batch, o)
		default:
			return batch
		}
	}
	return batch
}

// advance counts n more observations applied and wakes Sync callers.
func (p *Projector) advance(n int) {
	p.prog.Lock()
	defer p.prog.Unlock()
	p.applied += uint64(n)
	close(p.progress)
	p.progress = make(chan struct{})
}

// batchWrite is the scratch space of one batch: its changes, and for each
// observation the index in changes where its own changes end.
type batchWrite struct {
	changes []Change
	ends    []int
}

// applyBatch writes the changes of batch with one Apply. If that fails, it
// applies the changes of each entry on their own, so that one bad
// observation costs only itself, as before batching, and the changes of
// one observation still land together. Every payment row's done channel
// receives the result of the write that held it.
func (p *Projector) applyBatch(batch []entry, w *batchWrite) {
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	w.changes, w.ends = w.changes[:0], w.ends[:0]
	for i := range batch {
		var err error
		if w.changes, err = p.appendChanges(ctx, &batch[i], w.changes); err != nil {
			p.logFailure(&batch[i].obs.Event, err)
		}
		w.ends = append(w.ends, len(w.changes))
	}
	var err error
	if len(w.changes) > 0 {
		err = p.model.Apply(ctx, w.changes)
	}
	if err == nil || len(batch) == 1 {
		if err != nil {
			p.log.Error("read model update failed", "txn", uint64(w.changes[0].Txn), "err", err)
		}
		for i := range batch {
			batch[i].notify(err)
		}
		return
	}
	start := 0
	for i, end := range w.ends {
		var err error
		if end > start {
			err = p.applyOne(w.changes[start:end])
		}
		batch[i].notify(err)
		start = end
	}
}

// notify sends the result of the write of e's payment row, if e is one.
func (e *entry) notify(err error) {
	if e.done != nil {
		e.done <- err
		e.done = nil
	}
}

// applyOne applies the changes of one entry.
func (p *Projector) applyOne(changes []Change) error {
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	err := p.model.Apply(ctx, changes)
	if err != nil {
		p.log.Error("read model update failed", "txn", uint64(changes[0].Txn), "err", err)
	}
	return err
}

func (p *Projector) logFailure(e *core.Event, err error) {
	p.log.Error("read model update failed", "event", e.Kind.String(), "txn", uint64(e.Txn), "err", err)
}

// appendChanges appends the read-model changes for q to changes.
func (p *Projector) appendChanges(ctx context.Context, q *entry, changes []Change) ([]Change, error) {
	if q.payment != nil {
		return append(changes, PaymentChange(q.payment)), nil
	}
	o := &q.obs
	e := &o.Event
	// Only postings and switch transitions reach the read model.
	//exhaustive:ignore
	switch e.Kind {
	case core.EvPosting:
		c, ok, err := posting(ctx, p.payers, e, o.At)
		if ok {
			changes = append(changes, c)
		}
		return changes, err
	case core.EvTransition:
		return appendTransition(o, changes), nil
	}
	return changes, nil
}

// appendTransition appends the changes of a switch transition. The
// outcome is taken from the switch rather than from the PSP's terminal
// transition, which follows one PSP commit later with the same status
// (runtime.Trail.Settled), so that the read model holds the outcome as
// soon as the deciding transition is durable and both arrive in one
// write.
func appendTransition(o *runtime.Observation, changes []Change) []Change {
	e := &o.Event
	if e.Node != core.NodeSwitch {
		return changes
	}
	t := runtime.Transition{State: core.SwitchState(e.StateTo), At: o.At, Cause: o.Cause.String()}
	return appendSwitchState(changes, e.Txn, t)
}

// appendSwitchState appends the transition t of txn and, for a state that
// has decided the outcome (core.SwitchState.Status is terminal: a terminal
// state, or CREDIT_POSTED, which reports COMPLETED), the payment's
// outcome. A decided status never changes (I5), so the outcome written at
// CREDIT_POSTED is the one written again at COMPLETED. The Projector and
// the Reconciler both write a switch state through it.
func appendSwitchState(changes []Change, txn core.TxnID, t runtime.Transition) []Change {
	changes = append(changes, TransitionChange(txn, t))
	if st := t.State.Status(); st.Terminal() {
		changes = append(changes, OutcomeChange(txn, st))
	}
	return changes
}

// posting turns a bank posting into a change of the customer account it
// touches. A commit moves held money to settlement and touches no customer
// account, so it is attributed to the payer that payers remembered from the
// reserve.
func posting(ctx context.Context, payers *payerBook, e *core.Event, at time.Time) (Change, bool, error) {
	from, to, amt := e.Account, e.Account2, e.Amount
	d := Delta{Txn: e.Txn, At: at}
	acct := to
	// Only the request kinds that post are relevant.
	//exhaustive:ignore
	switch e.Msg {
	case core.MsgOpenAccount:
		d.Step, d.Available = StepOpening, amt
	case core.MsgCredit:
		d.Step, d.Available = StepCredit, amt
	case core.MsgDebitReserve:
		d.Step, d.Available, d.Held, acct = StepReserve, -amt, amt, from
		payers.remember(e.Txn, from)
	case core.MsgDebitVoid:
		d.Step, d.Available, d.Held = StepVoid, amt, -amt
		payers.forget(e.Txn)
	case core.MsgDebitCommit:
		d.Step, d.Held = StepCommit, -amt
		payer, err := payers.payer(ctx, e.Txn)
		if err != nil {
			return Change{}, false, err
		}
		acct = payer
	default:
		return Change{}, false, nil
	}
	if acct.Kind() != core.KindCustomer {
		return Change{}, false, nil
	}
	return DeltaChange(acct, d), true, nil
}

// payerBook remembers the payer of each reserved debit until its commit
// or void. It is safe for concurrent use.
type payerBook struct {
	mu     sync.Mutex
	payers map[core.TxnID]core.AccountID
	model  ReadModel
}

func newPayerBook(model ReadModel) *payerBook {
	return &payerBook{payers: map[core.TxnID]core.AccountID{}, model: model}
}

func (b *payerBook) remember(txn core.TxnID, payer core.AccountID) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.payers[txn] = payer
}

func (b *payerBook) forget(txn core.TxnID) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.payers, txn)
}

// payer returns and forgets the payer of txn, falling back to the stored
// payment if the reserve was not seen, as after a restart.
func (b *payerBook) payer(ctx context.Context, txn core.TxnID) (core.AccountID, error) {
	b.mu.Lock()
	payer, ok := b.payers[txn]
	delete(b.payers, txn)
	b.mu.Unlock()
	if ok {
		return payer, nil
	}
	return b.model.PayerOf(ctx, txn)
}
