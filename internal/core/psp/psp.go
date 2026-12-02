// Package psp implements the payer PSP actor: client idempotency keys with
// request fingerprints, Pay submission, the client deadline, and Status
// polling (docs/PROTOCOL.md §6).
package psp

import (
	"errors"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// PSP is the PSP actor. It implements core.Actor and core.PSPView.
type PSP struct{ env core.Env }

// New constructs a PSP for env. Call Recover before use.
func New(env core.Env) (*PSP, error) {
	return &PSP{env: env}, errors.New("psp: not implemented")
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor.
func (p *PSP) Recover() error { return nil }

// Handle implements core.Actor.
func (p *PSP) Handle(*core.Message) error { return nil }

// Fire implements core.Actor.
func (p *PSP) Fire(core.Timer) error { return nil }

// Requests implements core.PSPView.
func (p *PSP) Requests(func(core.IdemKey, core.Fingerprint, core.TxnID, core.PSPState)) {}
