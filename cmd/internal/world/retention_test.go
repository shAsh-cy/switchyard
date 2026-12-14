package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/invariant"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// pruneCounts counts Prune events per node kind and the payments created.
type pruneCounts struct {
	psp, sw, bank, payments int
}

func (c *pruneCounts) Observe(e *core.Event) {
	switch {
	case e.Kind == core.EvTransition && e.Node == core.NodePSP && e.StateFrom == 0:
		c.payments++
	case e.Kind != core.EvPrune:
	case e.Node == core.NodePSP:
		c.psp++
	case e.Node == core.NodeSwitch:
		c.sw++
	default:
		c.bank++
	}
}

// TestRetentionPrunesEverySettledRecord runs the retention profile with the
// real actors and checks that every invariant holds while the PSP, the
// switch, and the banks prune, and that by the end of the run they have
// pruned the record of every payment: the run drains only once no prune
// timer is pending.
func TestRetentionPrunesEverySettledRecord(t *testing.T) {
	for seed := uint64(1); seed <= 4; seed++ {
		var c pruneCounts
		cfg := sim.Config{
			Seed: seed, Profile: sim.ProfileRetention, Roles: world.Roles(), Monitor: invariant.New(),
			StateHash: trace.StateHash, Mode: sim.ModeRecord, Recorder: &c,
		}
		res, err := sim.Run(&cfg)
		if err != nil || res.Violation != nil {
			t.Fatalf("seed %d: err %v, violation %v", seed, err, res.Violation)
		}
		if c.payments == 0 || c.psp != c.payments || c.sw != c.payments || c.bank < c.payments {
			t.Fatalf("seed %d: %d payments, pruned %d at the PSP, %d at the switch, %d at the banks",
				seed, c.payments, c.psp, c.sw, c.bank)
		}
	}
}
