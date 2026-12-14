package sim

import (
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TestRetentionProfiles checks which profiles prune: the retention profile
// always, a swarm profile exactly when no fault can make a message's
// lifetime unbounded, and no other named profile.
func TestRetentionProfiles(t *testing.T) {
	ret, err := NewProfile(ProfileRetention, NewRand(1), NewRand(2))
	if err != nil {
		t.Fatal(err)
	}
	if !ret.Prune || ret.LossPPM != 0 || ret.DupPPM == 0 || ret.CrashEvery == 0 {
		t.Fatalf("retention profile %+v", ret)
	}
	if !strings.Contains(ret.Summary(), "prunes settled records after") || ret.AppendBinary(nil)[0] != profileVersion+profileVersionPrune {
		t.Fatalf("retention profile summary %q or version %d", ret.Summary(), ret.AppendBinary(nil)[0])
	}
	pruning := 0
	for seed := uint64(1); seed <= 256; seed++ {
		st := NewStreams(seed)
		p, err := NewProfile(ProfileSwarm, &st.Swarm, &st.Group)
		if err != nil {
			t.Fatal(err)
		}
		if p.Prune != (p.LossPPM == 0 && p.PartitionEvery == 0 && p.JumpEvery == 0) {
			t.Fatalf("seed %d: Prune %v for %s", seed, p.Prune, p.Summary())
		}
		if p.Prune {
			pruning++
		}
	}
	if pruning < 16 || pruning > 48 {
		t.Fatalf("%d of 256 swarm profiles prune, want about an eighth", pruning)
	}
	for _, name := range []string{ProfileCalm, ProfileLossy, ProfilePartitions, ProfileCrashy, ProfileClocks, ProfileTimeouts} {
		if p, _ := NewProfile(name, NewRand(1), NewRand(2)); p.Prune || p.RetentionWindow(core.DefaultConfig()) != 0 {
			t.Fatalf("profile %s prunes", name)
		}
	}
}

// TestRetentionWindowBound checks the window formula on fixed values.
func TestRetentionWindowBound(t *testing.T) {
	p := Profile{Prune: true, LatencyMax: 10 * core.Millisecond, Jitter: 2 * core.Millisecond,
		SpikeMax: 2 * core.Second, ReorderMax: 50 * core.Millisecond, GroupWindow: 10 * core.Millisecond,
		DowntimeMax: 3 * core.Second}
	// silence max(4 s, 2 s + 3 s) = 5 s; in flight 2.072 s;
	// 2 * 7.072 s + 1 s = 15.144 s, plus 1% = 15.29544 s.
	if got, want := p.RetentionWindow(core.DefaultConfig()), 15_295_440*core.Microsecond; got != want {
		t.Fatalf("window %v, want %v", got, want)
	}
	p.DowntimeMax = 0
	// silence is the client's 4 s retry: 2 * 6.072 s + 1 s = 13.144 s, plus 1%.
	if got, want := p.RetentionWindow(core.DefaultConfig()), 13_275_440*core.Microsecond; got != want {
		t.Fatalf("window %v, want %v", got, want)
	}
}

// fixedClient is a clientEnv whose clock the test sets.
type fixedClient struct {
	t    core.Time
	sent int
}

func (c *fixedClient) now() core.Time                                { return c.t }
func (*fixedClient) scheduleItem(item)                               {}
func (c *fixedClient) sendClient(*core.Message)                      { c.sent++ }
func (*fixedClient) clientViolation(core.NodeID, core.Paise, string) {}
func (*fixedClient) clientViolationTxn(core.TxnID, string)           {}

// TestWorkloadHorizon checks that with a horizon, duplicate and keyReuse
// pick only requests issued within it, and fall back to a new payment when
// there is none.
func TestWorkloadHorizon(t *testing.T) {
	env := &fixedClient{}
	w := workload{env: env, r: NewRand(7), banks: 2, perBank: 2, horizon: 4 * core.Second}
	w.genesis()
	for i := range 10 {
		env.t = core.Time(int64(i) * int64(core.Second))
		w.normal()
	}
	if got := w.recent(); got != 5 {
		t.Fatalf("recent() = %d at 9 s, want 5 (issued at 5 s)", got)
	}
	for range 50 {
		w.duplicate()
		w.keyReuse()
		last := w.reqs[len(w.reqs)-1].msg.Key
		if last < 6 {
			t.Fatalf("picked key %d, issued before the horizon", last)
		}
	}
	env.t = env.t.Add(10 * core.Second)
	keys := w.lastKey
	w.duplicate()
	if w.lastKey != keys+1 {
		t.Fatal("duplicate with nothing within the horizon did not issue a new payment")
	}
	w.horizon = 0
	if w.recent() != 0 {
		t.Fatal("recent() without a horizon is not 0")
	}
}

// TestExplicitProtocolKeepsRetention checks that explicit protocol
// timeouts are used as given, their retention window included, and that a
// pruning profile derives its window only for the default timeouts.
func TestExplicitProtocolKeepsRetention(t *testing.T) {
	protocolOf := func(p core.Config) core.Config {
		t.Helper()
		cfg := *baseConfig(1, ProfileRetention, newFakeMonitor())
		cfg.Protocol = p
		if err := cfg.resolve(); err != nil {
			t.Fatal(err)
		}
		s, err := newEngine(&cfg)
		if err != nil {
			t.Fatal(err)
		}
		return s.protocol
	}
	if got := protocolOf(core.Config{}); got.Retention == 0 {
		t.Fatal("the retention profile derived no window for the default timeouts")
	}
	explicit := core.DefaultConfig()
	if got := protocolOf(explicit); got != explicit {
		t.Fatalf("explicit timeouts %+v became %+v", explicit, got)
	}
	explicit.Retention = 300 * core.Second
	if got := protocolOf(explicit); got != explicit {
		t.Fatalf("explicit timeouts %+v became %+v", explicit, got)
	}
}

// TestTimeoutsKeepRetention checks that scaling the timeouts keeps the
// fields it does not scale.
func TestTimeoutsKeepRetention(t *testing.T) {
	p := Profile{TimeoutScalePPM: 2500}
	c := core.DefaultConfig()
	c.Retention = 300 * core.Second
	got := p.Timeouts(c)
	if got.Retention != c.Retention || got.RetryCap != c.RetryCap || got.PollCap != c.PollCap {
		t.Fatalf("Timeouts(%+v) = %+v", c, got)
	}
	if got.ReserveDeadline >= c.ReserveDeadline {
		t.Fatalf("reserve deadline not scaled: %v", got.ReserveDeadline)
	}
}
