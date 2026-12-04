package sim

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// forgetfulBank is the fake bank with a view of a counter that it keeps in
// memory only, as a step that leaves part of its change out of its batch.
type forgetfulBank struct {
	fakeBank
	handled core.Paise
}

func (b *forgetfulBank) Handle(m *core.Message) error {
	b.handled++
	return b.fakeBank.Handle(m)
}

func (b *forgetfulBank) Balances(visit func(core.AccountID, core.Paise)) {
	visit(core.NewAccountID(b.env.Node, core.FirstCustomerAccount), b.handled)
}

func (b *forgetfulBank) Txns(func(core.TxnID, core.DebitState, core.CreditState, core.Paise)) {}

func TestRecheckCatchesStateMissingFromStorage(t *testing.T) {
	cfg := baseConfig(3, "calm", newFakeMonitor())
	cfg.Roles.Bank = func(env core.Env) (core.Actor, error) {
		return &forgetfulBank{fakeBank: fakeBank{fakeBase{env: env}}}, nil
	}
	if _, err := Run(cfg); !errors.Is(err, ErrRecoveryMismatch) {
		t.Fatalf("err = %v, want ErrRecoveryMismatch", err)
	}
}

func TestRecheckLeavesTheRunUnchanged(t *testing.T) {
	for _, profile := range []string{"calm", "crashy", "swarm"} {
		m := newFakeMonitor()
		res, err := Run(baseConfig(5, profile, m))
		if err != nil {
			t.Fatalf("%s: %v", profile, err)
		}
		if m.lastSeq != res.Events || m.kinds[core.EvEnd] != 1 {
			t.Fatalf("%s: last seq %d, events %d, end events %d", profile, m.lastSeq, res.Events, m.kinds[core.EvEnd])
		}
	}
}
