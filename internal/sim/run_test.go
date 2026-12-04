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
		func(c *Config) { c.Payments = -1 },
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

// TestPaymentsCap checks that the workload issues exactly Payments
// requests, that the run still settles, and that a cap of zero leaves the
// run unchanged.
func TestPaymentsCap(t *testing.T) {
	for _, n := range []int{1, 3, 10} {
		m := newFakeMonitor()
		c := baseConfig(3, "lossy", m)
		c.Payments = n
		res, err := Run(c)
		if err != nil {
			t.Fatal(err)
		}
		if res.Payments != n || !m.Settled() || res.Violation != nil {
			t.Fatalf("cap %d: %d payments, settled %v, violation %v", n, res.Payments, m.Settled(), res.Violation)
		}
	}
	a, errA := Run(baseConfig(3, "swarm", newFakeMonitor()))
	c := baseConfig(3, "swarm", newFakeMonitor())
	c.Payments = 0
	b, errB := Run(c)
	if errA != nil || errB != nil || a.Events != b.Events || a.StateHash != b.StateHash {
		t.Fatalf("cap 0 changed the run: %+v %+v", a, b)
	}
}

func TestNamedProfilesInjectTheirFaults(t *testing.T) {
	tests := []struct {
		profile string
		kind    core.EventKind
		flag    uint8
	}{
		{ProfileLossy, core.EvDrop, 0},
		{ProfileLossy, core.EvDeliver, core.FlagDuplicate},
		{ProfileLossy, core.EvDeliver, core.FlagDelayed},
		{ProfilePartitions, core.EvPartition, 0},
		{ProfilePartitions, core.EvHeal, 0},
		{ProfileCrashy, core.EvCrash, 0},
		{ProfileCrashy, core.EvCrash, core.FlagMidStep},
		{ProfileCrashy, core.EvRestart, 0},
		{ProfileClocks, core.EvClockJump, 0},
	}
	for _, tc := range tests {
		m := newFakeMonitor()
		c := baseConfig(5, tc.profile, m)
		c.FaultPhase = DefaultFaultPhase
		if _, err := Run(c); err != nil {
			t.Fatalf("%s: %v", tc.profile, err)
		}
		if countKind(m, tc.kind, tc.flag) == 0 {
			t.Fatalf("%s: no %v events with flags %#x", tc.profile, tc.kind, tc.flag)
		}
	}
	m := newFakeMonitor()
	if _, err := Run(baseConfig(5, ProfileCalm, m)); err != nil {
		t.Fatal(err)
	}
	for _, k := range []core.EventKind{core.EvDrop, core.EvPartition, core.EvCrash, core.EvClockJump} {
		if countKind(m, k, 0) != 0 {
			t.Fatalf("calm profile produced %v events", k)
		}
	}
}
