package api

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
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

// Projector is the runtime Sink that keeps the API's read model: account
// balances and ledger entries from postings, switch transitions, and the
// PSP's terminal statuses.
//
// Record only queues the observation, so a slow read-model store does not
// stall the actors' loops. One writer goroutine, Run, takes everything
// queued, applies it in order with one write, and then forwards each
// observation to the next Sink (the tracker), so a waiter the tracker wakes
// reads a read model that includes the event. An actor waits in Record only
// while the backlog is full, that is when the store has fallen
// DefaultProjectorBacklog observations behind; each write is bounded by the
// Projector's timeout.
//
// If a batch fails it is retried one change at a time, and a change that
// still fails is logged and skipped; the read model is a
// projection and the banks' ledgers remain authoritative. Observations still
// queued when the process stops are lost, as are the events of a commit
// whose outcome was unknown (ADR 0013): for those payments the read model
// can miss balance changes, transitions, or the final status. The ledger
// journal, which switchyard-server audit verifies, is the record of truth.
type Projector struct {
	model   ReadModel
	log     *slog.Logger
	timeout time.Duration
	queue   chan runtime.Observation
	stopped chan struct{}
	next    runtime.Sink
	mu      sync.Mutex
	payers  map[core.TxnID]core.AccountID

	// enq orders sends into queue with queued, the number sent so far.
	enq    sync.Mutex
	queued uint64
	// prog guards applied, the number of observations applied and
	// forwarded, and progress, closed and replaced after each one.
	prog     sync.Mutex
	applied  uint64
	progress chan struct{}
}

// ErrProjectorStopped reports that the Projector's writer has stopped.
var ErrProjectorStopped = errors.New("api: read model projector stopped")

// NewProjector returns a Projector writing to model, bounding each write
// by timeout. It applies nothing until Run is started.
func NewProjector(model ReadModel, log *slog.Logger, timeout time.Duration) *Projector {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Projector{
		model: model, log: log, timeout: timeout,
		queue:    make(chan runtime.Observation, DefaultProjectorBacklog),
		stopped:  make(chan struct{}),
		payers:   map[core.TxnID]core.AccountID{},
		progress: make(chan struct{}),
	}
}

// Forward implements runtime.Forwarder.
func (p *Projector) Forward(next runtime.Sink) { p.next = next }

// Record implements runtime.Sink. It queues o, waiting while the backlog is
// full, and drops o once Run has returned.
func (p *Projector) Record(o *runtime.Observation) {
	p.enq.Lock()
	defer p.enq.Unlock()
	select {
	case p.queue <- *o:
		p.queued++
	case <-p.stopped:
	}
}

// Sync waits until every observation recorded before the call has been
// applied to the read model and forwarded, so a client that learned of an
// event from the protocol can read it back. It returns ctx's error if ctx
// ends first and ErrProjectorStopped if Run has returned. While the backlog
// is full it first waits, like Record, for the writer to free a slot.
func (p *Projector) Sync(ctx context.Context) error {
	p.enq.Lock()
	target := p.queued
	p.enq.Unlock()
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
// It takes every observation queued at the time, up to
// DefaultProjectorBatch, and writes them with one Apply, so the read model
// keeps up with many actors at the cost of one durable write per batch
// rather than one per observation.
func (p *Projector) Run(ctx context.Context) {
	defer close(p.stopped)
	batch := make([]runtime.Observation, 0, DefaultProjectorBatch)
	changes := make([]Change, 0, DefaultProjectorBatch)
	for {
		select {
		case o := <-p.queue:
			batch = p.drain(append(batch[:0], o))
			changes = p.applyBatch(batch, changes[:0])
			if p.next != nil {
				for i := range batch {
					p.next.Record(&batch[i])
				}
			}
			p.advance(len(batch))
		case <-ctx.Done():
			return
		}
	}
}

// drain appends observations already queued, without waiting, until the
// batch is full.
func (p *Projector) drain(batch []runtime.Observation) []runtime.Observation {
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

// applyBatch writes the changes of batch with one Apply. If that fails, it
// applies them one at a time, so that one bad change costs only its own
// observation, as before batching. changes is scratch space; the grown
// slice is returned for reuse.
func (p *Projector) applyBatch(batch []runtime.Observation, changes []Change) []Change {
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	for i := range batch {
		c, ok, err := p.change(ctx, &batch[i])
		if err != nil {
			p.logFailure(&batch[i].Event, err)
		}
		if ok {
			changes = append(changes, c)
		}
	}
	if err := p.model.Apply(ctx, changes); err == nil || len(changes) == 1 {
		if err != nil {
			p.log.Error("read model update failed", "txn", uint64(changes[0].Txn), "err", err)
		}
		return changes
	}
	for i := range changes {
		one, cancel := context.WithTimeout(context.Background(), p.timeout)
		if err := p.model.Apply(one, changes[i:i+1]); err != nil {
			p.log.Error("read model update failed", "txn", uint64(changes[i].Txn), "err", err)
		}
		cancel()
	}
	return changes
}

func (p *Projector) logFailure(e *core.Event, err error) {
	p.log.Error("read model update failed", "event", e.Kind.String(), "txn", uint64(e.Txn), "err", err)
}

// change returns the read-model change for o, and false if o changes
// nothing.
func (p *Projector) change(ctx context.Context, o *runtime.Observation) (Change, bool, error) {
	e := &o.Event
	// Only postings and transitions reach the read model.
	//exhaustive:ignore
	switch e.Kind {
	case core.EvPosting:
		return p.posting(ctx, e, o.At)
	case core.EvTransition:
		c, ok := transition(o)
		return c, ok, nil
	}
	return Change{}, false, nil
}

func transition(o *runtime.Observation) (Change, bool) {
	e := &o.Event
	if e.Node == core.NodeSwitch {
		t := runtime.Transition{State: core.SwitchState(e.StateTo), At: o.At, Cause: o.Cause.String()}
		return TransitionChange(e.Txn, t), true
	}
	if e.Node != core.NodePSP {
		return Change{}, false
	}
	tr := runtime.Trail{PSP: core.PSPState(e.StateTo)}
	if st := tr.Status(); st.Terminal() {
		return OutcomeChange(e.Txn, st), true
	}
	return Change{}, false
}

// posting turns a bank posting into a change of the customer account it
// touches. A commit moves held money to settlement and touches no customer
// account, so it is attributed to the payer remembered from the reserve.
func (p *Projector) posting(ctx context.Context, e *core.Event, at time.Time) (Change, bool, error) {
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
		p.remember(e.Txn, from)
	case core.MsgDebitVoid:
		d.Step, d.Available, d.Held = StepVoid, amt, -amt
		p.forget(e.Txn)
	case core.MsgDebitCommit:
		d.Step, d.Held = StepCommit, -amt
		payer, err := p.payer(ctx, e.Txn)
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

func (p *Projector) remember(txn core.TxnID, payer core.AccountID) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.payers[txn] = payer
}

func (p *Projector) forget(txn core.TxnID) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.payers, txn)
}

// payer returns and forgets the payer of txn, falling back to the stored
// payment after a restart.
func (p *Projector) payer(ctx context.Context, txn core.TxnID) (core.AccountID, error) {
	p.mu.Lock()
	payer, ok := p.payers[txn]
	delete(p.payers, txn)
	p.mu.Unlock()
	if ok {
		return payer, nil
	}
	return p.model.PayerOf(ctx, txn)
}
