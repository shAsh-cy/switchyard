package api

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Projector is the runtime Sink that keeps the API's read model: account
// balances and ledger entries from postings, switch transitions, and the
// PSP's terminal statuses. The runtime calls it after each commit and before
// releasing the messages committed with it, so the read model is never
// behind what a client can learn from the protocol.
//
// If a write fails the event is logged and skipped; the read model is a
// projection and the banks' ledgers remain authoritative.
type Projector struct {
	model   ReadModel
	log     *slog.Logger
	timeout time.Duration
	mu      sync.Mutex
	payers  map[core.TxnID]core.AccountID
}

// NewProjector returns a Projector writing to model, bounding each write
// by timeout.
func NewProjector(model ReadModel, log *slog.Logger, timeout time.Duration) *Projector {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Projector{model: model, log: log, timeout: timeout, payers: map[core.TxnID]core.AccountID{}}
}

// Record implements runtime.Sink.
func (p *Projector) Record(o *runtime.Observation) {
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	e := &o.Event
	var err error
	if e.Kind == core.EvPosting {
		err = p.posting(ctx, e, o.At)
	}
	if e.Kind == core.EvTransition {
		err = p.transition(ctx, o)
	}
	if err != nil {
		p.log.Error("read model update failed", "event", e.Kind.String(), "txn", uint64(e.Txn), "err", err)
	}
}

func (p *Projector) transition(ctx context.Context, o *runtime.Observation) error {
	e := &o.Event
	if e.Node == core.NodeSwitch {
		t := runtime.Transition{State: core.SwitchState(e.StateTo), At: o.At, Cause: o.Cause.String()}
		return p.model.AppendTransition(ctx, e.Txn, t)
	}
	if e.Node != core.NodePSP {
		return nil
	}
	tr := runtime.Trail{PSP: core.PSPState(e.StateTo)}
	if st := tr.Status(); st.Terminal() {
		return p.model.SetOutcome(ctx, e.Txn, st)
	}
	return nil
}

// posting turns a bank posting into a change of the customer account it
// touches. A commit moves held money to settlement and touches no customer
// account, so it is attributed to the payer remembered from the reserve.
func (p *Projector) posting(ctx context.Context, e *core.Event, at time.Time) error {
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
			return err
		}
		acct = payer
	default:
		return nil
	}
	if acct.Kind() != core.KindCustomer {
		return nil
	}
	return p.model.ApplyDelta(ctx, acct, d)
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
