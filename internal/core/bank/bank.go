// Package bank implements the bank actor: a double-entry ledger with an
// inbox, a debit-side and a credit-side state machine per transaction, and
// tombstones (docs/PROTOCOL.md §5).
package bank

import (
	"errors"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Bank is the bank actor. It implements core.Actor and core.BankView.
type Bank struct{ env core.Env }

// New constructs a bank for env. Call Recover before use.
func New(env core.Env) (*Bank, error) {
	return &Bank{env: env}, errors.New("bank: not implemented")
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor.
func (b *Bank) Recover() error { return nil }

// Handle implements core.Actor.
func (b *Bank) Handle(*core.Message) error { return nil }

// Fire implements core.Actor.
func (b *Bank) Fire(core.Timer) error { return nil }

// Balances implements core.BankView.
func (b *Bank) Balances(func(core.AccountID, core.Paise)) {}

// Txns implements core.BankView.
func (b *Bank) Txns(func(core.TxnID, core.DebitState, core.CreditState, core.Paise)) {}
