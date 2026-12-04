// Package memrepo is the in-memory implementation of the API's
// repositories. It serves unit tests and local runs without a database;
// its contents are lost when the process exits.
package memrepo

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

type idemID struct{ keyID, key string }

type ledger struct {
	bal     api.Balance
	entries []api.Entry
}

// Repo implements every repository interface of package api. It is safe
// for concurrent use.
type Repo struct {
	mu          sync.Mutex
	sandboxes   map[core.TenantID]api.Sandbox
	keys        map[string]api.KeyRecord
	accounts    map[core.AccountID]api.Account
	ledgers     map[core.AccountID]*ledger
	payments    map[core.TxnID]api.Payment
	counts      map[core.TenantID]int
	transitions map[core.TxnID][]runtime.Transition
	outcomes    map[core.TxnID]core.PaymentStatus
	idem        map[idemID]api.IdemRecord
	hashes      map[core.IdemKey]idemID
}

// New returns an empty Repo.
func New() *Repo {
	return &Repo{
		sandboxes: map[core.TenantID]api.Sandbox{}, keys: map[string]api.KeyRecord{},
		accounts: map[core.AccountID]api.Account{}, ledgers: map[core.AccountID]*ledger{},
		payments: map[core.TxnID]api.Payment{}, counts: map[core.TenantID]int{},
		transitions: map[core.TxnID][]runtime.Transition{}, outcomes: map[core.TxnID]core.PaymentStatus{},
		idem: map[idemID]api.IdemRecord{}, hashes: map[core.IdemKey]idemID{},
	}
}

// Ping implements api.Pinger.
func (r *Repo) Ping(context.Context) error { return nil }

// CreateSandbox implements api.SandboxRepo.
func (r *Repo) CreateSandbox(_ context.Context, s api.Sandbox, k api.KeyRecord, accts []api.Account) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.sandboxes[s.ID]; ok {
		return fmt.Errorf("sandbox %d: %w", s.ID, api.ErrConflict)
	}
	if _, ok := r.keys[k.ID]; ok {
		return fmt.Errorf("key %s: %w", k.ID, api.ErrConflict)
	}
	for _, a := range accts {
		if _, ok := r.accounts[a.ID]; ok {
			return fmt.Errorf("account %x: %w", uint64(a.ID), api.ErrConflict)
		}
	}
	r.sandboxes[s.ID] = s
	r.keys[k.ID] = k
	for _, a := range accts {
		r.accounts[a.ID] = a
	}
	return nil
}

// CountActiveSandboxes implements api.SandboxRepo.
func (r *Repo) CountActiveSandboxes(_ context.Context, origin string, now time.Time) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, s := range r.sandboxes {
		if s.Origin == origin && now.Before(s.ExpiresAt) {
			n++
		}
	}
	return n, nil
}

// DeleteExpired implements api.SandboxRepo.
func (r *Repo) DeleteExpired(_ context.Context, now time.Time) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for id, s := range r.sandboxes {
		if now.Before(s.ExpiresAt) {
			continue
		}
		r.deleteSandbox(id)
		n++
	}
	return n, nil
}

func (r *Repo) deleteSandbox(id core.TenantID) {
	delete(r.sandboxes, id)
	delete(r.counts, id)
	for k, key := range r.keys {
		if key.Sandbox == id {
			delete(r.keys, k)
			r.deleteIdem(k)
		}
	}
	for a, acct := range r.accounts {
		if acct.Sandbox == id {
			delete(r.accounts, a)
			delete(r.ledgers, a)
		}
	}
	for t, p := range r.payments {
		if p.Sandbox == id {
			delete(r.payments, t)
			delete(r.transitions, t)
			delete(r.outcomes, t)
		}
	}
}

func (r *Repo) deleteIdem(keyID string) {
	for id, rec := range r.idem {
		if id.keyID == keyID {
			delete(r.idem, id)
			delete(r.hashes, rec.Hash)
		}
	}
}

// LookupKey implements api.KeyRepo.
func (r *Repo) LookupKey(_ context.Context, id string) (api.KeyRecord, api.Sandbox, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	k, ok := r.keys[id]
	if !ok {
		return api.KeyRecord{}, api.Sandbox{}, api.ErrNotFound
	}
	return k, r.sandboxes[k.Sandbox], nil
}

// Account implements api.AccountRepo.
func (r *Repo) Account(_ context.Context, id core.AccountID) (api.Account, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a, ok := r.accounts[id]
	if !ok {
		return api.Account{}, api.ErrNotFound
	}
	return a, nil
}

// Balance implements api.AccountRepo.
func (r *Repo) Balance(_ context.Context, id core.AccountID) (api.Balance, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if l, ok := r.ledgers[id]; ok {
		return l.bal, nil
	}
	return api.Balance{}, nil
}

// Entries implements api.AccountRepo.
func (r *Repo) Entries(_ context.Context, id core.AccountID, before uint64, limit int) ([]api.Entry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	l, ok := r.ledgers[id]
	if !ok {
		return nil, nil
	}
	var out []api.Entry
	for i := len(l.entries) - 1; i >= 0 && len(out) < limit; i-- {
		if e := l.entries[i]; before == 0 || e.Seq < before {
			out = append(out, e)
		}
	}
	return out, nil
}

// Apply implements api.ReadModel.
func (r *Repo) Apply(_ context.Context, changes []api.Change) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range changes {
		c := &changes[i]
		switch c.Kind {
		case api.ChangeDelta:
			r.applyDelta(c.Account, c.Delta)
		case api.ChangeTransition:
			r.transitions[c.Txn] = append(r.transitions[c.Txn], c.Transition)
		case api.ChangeOutcome:
			r.outcomes[c.Txn] = c.Status
		default:
			return fmt.Errorf("memrepo: unknown change kind %d", c.Kind)
		}
	}
	return nil
}

// applyDelta updates a balance and appends its entry. The caller holds
// r.mu.
func (r *Repo) applyDelta(acct core.AccountID, d api.Delta) {
	l, ok := r.ledgers[acct]
	if !ok {
		l = &ledger{}
		r.ledgers[acct] = l
	}
	l.bal.Available += d.Available
	l.bal.Held += d.Held
	l.entries = append(l.entries, api.Entry{Seq: uint64(len(l.entries)) + 1, Txn: d.Txn, Step: d.Step,
		Amount: d.Available, BalanceAfter: l.bal.Available, At: d.At})
}

// ApplyDelta applies one delta, as Apply would.
func (r *Repo) ApplyDelta(ctx context.Context, acct core.AccountID, d api.Delta) error {
	return r.Apply(ctx, []api.Change{api.DeltaChange(acct, d)})
}

// AppendTransition appends one transition, as Apply would.
func (r *Repo) AppendTransition(ctx context.Context, txn core.TxnID, t runtime.Transition) error {
	return r.Apply(ctx, []api.Change{api.TransitionChange(txn, t)})
}

// SetOutcome sets one outcome, as Apply would.
func (r *Repo) SetOutcome(ctx context.Context, txn core.TxnID, st core.PaymentStatus) error {
	return r.Apply(ctx, []api.Change{api.OutcomeChange(txn, st)})
}

// PayerOf implements api.ReadModel.
func (r *Repo) PayerOf(_ context.Context, txn core.TxnID) (core.AccountID, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.payments[txn]
	if !ok {
		return 0, api.ErrNotFound
	}
	return p.Payer, nil
}

// CreatePayment implements api.PaymentRepo.
func (r *Repo) CreatePayment(_ context.Context, p api.Payment) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.payments[p.ID]; ok {
		return nil
	}
	p.Status, p.Transitions = 0, nil
	r.payments[p.ID] = p
	r.counts[p.Sandbox]++
	return nil
}

// Payment implements api.PaymentRepo.
func (r *Repo) Payment(_ context.Context, id core.TxnID) (api.Payment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.payments[id]
	if !ok {
		return api.Payment{}, api.ErrNotFound
	}
	p.Transitions = slices.Clone(r.transitions[id])
	p.Status = core.StatusPending
	if st, ok := r.outcomes[id]; ok {
		p.Status = st
	}
	return p, nil
}

// PendingScenarios implements api.PaymentRepo.
func (r *Repo) PendingScenarios(_ context.Context, limit int) (map[core.TxnID]runtime.Scenario, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var pending []api.Payment
	for id, p := range r.payments {
		if _, done := r.outcomes[id]; !done && p.Scenario != runtime.ScenarioNone {
			pending = append(pending, p)
		}
	}
	slices.SortFunc(pending, func(a, b api.Payment) int {
		if c := a.CreatedAt.Compare(b.CreatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	out := map[core.TxnID]runtime.Scenario{}
	for _, p := range pending[:min(limit, len(pending))] {
		out[p.ID] = p.Scenario
	}
	return out, nil
}

// CountPayments implements api.PaymentRepo.
func (r *Repo) CountPayments(_ context.Context, sandbox core.TenantID) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.counts[sandbox], nil
}

// Begin implements api.IdempotencyRepo.
func (r *Repo) Begin(_ context.Context, rec api.IdemRecord, now time.Time) (api.IdemRecord, api.BeginOutcome, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := idemID{rec.KeyID, rec.Key}
	old, ok := r.idem[id]
	if !ok {
		if other, taken := r.hashes[rec.Hash]; taken && other != id {
			return api.IdemRecord{}, api.BeginCollision, nil
		}
		r.idem[id] = rec
		r.hashes[rec.Hash] = id
		return rec, api.BeginAcquired, nil
	}
	switch {
	case old.Fingerprint != rec.Fingerprint:
		return old, api.BeginMismatch, nil
	case old.Response != nil:
		return old, api.BeginReplay, nil
	case now.Before(old.LockedUntil):
		return old, api.BeginInFlight, nil
	}
	old.LockedUntil = rec.LockedUntil
	r.idem[id] = old
	return old, api.BeginAcquired, nil
}

// Complete implements api.IdempotencyRepo.
func (r *Repo) Complete(_ context.Context, keyID, key string, resp api.StoredResponse) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := idemID{keyID, key}
	rec, ok := r.idem[id]
	if !ok {
		return api.ErrNotFound
	}
	resp.Body = slices.Clone(resp.Body)
	rec.Response = &resp
	r.idem[id] = rec
	return nil
}

// Release implements api.IdempotencyRepo.
func (r *Repo) Release(_ context.Context, keyID, key string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := idemID{keyID, key}
	if rec, ok := r.idem[id]; ok {
		delete(r.idem, id)
		delete(r.hashes, rec.Hash)
	}
	return nil
}
