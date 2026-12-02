package sim

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func baseConfig(seed uint64, profile string, m Monitor) *Config {
	return &Config{
		Seed:       seed,
		Profile:    profile,
		Roles:      fakeRoles(),
		Monitor:    m,
		FaultPhase: 5 * core.Second,
		Liveness:   60 * core.Second,
		StateHash:  fnvStateHash,
	}
}

func TestRunCompletesAndSettles(t *testing.T) {
	for _, profile := range []string{"calm", "lossy", "partitions", "crashy", "clocks", "swarm"} {
		t.Run(profile, func(t *testing.T) {
			m := newFakeMonitor()
			res, err := Run(baseConfig(3, profile, m))
			if err != nil {
				t.Fatalf("Run: %v", err)
			}
			if m.badSeq || m.lastSeq != res.Events {
				t.Fatalf("sequence numbers not dense: last %d, events %d", m.lastSeq, res.Events)
			}
			if res.Payments == 0 || len(m.submitted) == 0 {
				t.Fatalf("no payments: %+v", res)
			}
			if !m.Settled() {
				t.Fatalf("run ended unsettled: %d submitted, %d completed", len(m.submitted), len(m.completed))
			}
			if m.finals != 1 || res.Violation != nil {
				t.Fatalf("finals = %d, violation = %v", m.finals, res.Violation)
			}
			want := []core.Phase{core.PhaseFault, core.PhaseHeal, core.PhaseQuiesce, core.PhaseAudit}
			if len(m.phases) != len(want) {
				t.Fatalf("phases = %v", m.phases)
			}
			for i := range want {
				if m.phases[i] != want[i] {
					t.Fatalf("phases = %v", m.phases)
				}
			}
			if m.kinds[core.EvEnd] != 1 || res.StateHash == 0 || res.ProfileDigest == 0 || res.ProfileSummary == "" {
				t.Fatalf("end = %d, result %+v", m.kinds[core.EvEnd], res)
			}
			t.Logf("%s: %d events, %d payments, end %d ms, kinds %v; %s", profile, res.Events, res.Payments,
				res.End/core.Time(core.Millisecond), m.kinds, res.ProfileSummary)
		})
	}
}

func TestRunConfigErrors(t *testing.T) {
	if _, err := Run(nil); !errors.Is(err, ErrConfig) {
		t.Fatalf("nil config: %v", err)
	}
	tests := []func(c *Config){
		func(c *Config) { c.Monitor = nil },
		func(c *Config) { c.Banks = 14 },
		func(c *Config) { c.Banks = -1 },
		func(c *Config) { c.AccountsPerBank = -1 },
		func(c *Config) { c.Roles.Bank = nil },
		func(c *Config) { c.Mode = 9 },
		func(c *Config) { c.Profile = "nope" },
	}
	for i, mutate := range tests {
		c := baseConfig(1, "", newFakeMonitor())
		mutate(c)
		if _, err := Run(c); !errors.Is(err, ErrConfig) {
			t.Fatalf("case %d: err = %v", i, err)
		}
	}
}
