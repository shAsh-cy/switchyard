package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/invariant"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// openedFirst is the first account number the workload opens
// (sim.openedFirst with the default four accounts per bank).
const openedFirst = core.FirstCustomerAccount + 1000 + 4

// tenantCounts counts the events that show the workload opening accounts
// and paying within and across tenants.
type tenantCounts struct {
	opens, opened, conflicts int
	openedCredits            int
}

func (c *tenantCounts) Observe(e *core.Event) {
	if e.Kind == core.EvPosting && e.Msg == core.MsgCredit && e.Account2.Number() >= openedFirst {
		c.openedCredits++
	}
	if e.Kind != core.EvSend {
		return
	}
	switch {
	case e.Msg == core.MsgOpenAccount:
		c.opens++
	case e.Msg == core.MsgOpenReply && e.Result == core.ResultOpened:
		c.opened++
	case e.Msg == core.MsgOpenReply && core.Reason(e.StateFrom) == core.ReasonIdemMismatch:
		c.conflicts++
	}
}

// TestWorkloadOpensAccountsForTenants checks that the simulated workload
// opens accounts (with repeats and conflicting repeats) and pays into opened
// accounts, and that such runs pass every invariant, I10 included. That
// payments across tenants are issued and refused is shown by M14, which I10
// catches.
func TestWorkloadOpensAccountsForTenants(t *testing.T) {
	var total tenantCounts
	for seed := uint64(1); seed <= 10; seed++ {
		var c tenantCounts
		cfg := sim.Config{
			Seed: seed, Profile: "lossy", Roles: world.Roles(), Monitor: invariant.New(),
			StateHash: trace.StateHash, Mode: sim.ModeRecord, Recorder: &c,
		}
		res, err := sim.Run(&cfg)
		if err != nil || res.Violation != nil {
			t.Fatalf("seed %d: err %v, violation %v", seed, err, res.Violation)
		}
		total.opens += c.opens
		total.opened += c.opened
		total.conflicts += c.conflicts
		total.openedCredits += c.openedCredits
	}
	if total.opens == 0 || total.opened == 0 || total.conflicts == 0 || total.openedCredits == 0 {
		t.Fatalf("counts %+v: the workload does not exercise opening and tenants", total)
	}
	t.Logf("counts over 10 seeds: %+v", total)
}
