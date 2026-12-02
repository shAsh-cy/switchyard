// Package switching implements the switch actor: the payment state machine
// with a transactional outbox, fencing, deadlines, and retries
// (docs/PROTOCOL.md §4). The package is not named "switch" because that is a
// Go keyword.
package switching

import (
	"errors"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Switch is the switch actor. It implements core.Actor and core.SwitchView.
type Switch struct{ env core.Env }

// New constructs a switch for env. Call Recover before use.
func New(env core.Env) (*Switch, error) {
	return &Switch{env: env}, errors.New("switching: not implemented")
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor.
func (s *Switch) Recover() error { return nil }

// Handle implements core.Actor.
func (s *Switch) Handle(*core.Message) error { return nil }

// Fire implements core.Actor.
func (s *Switch) Fire(core.Timer) error { return nil }

// Txns implements core.SwitchView.
func (s *Switch) Txns(func(core.TxnID, core.SwitchState)) {}
