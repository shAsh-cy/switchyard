package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestClockModelOffsetAndDrift(t *testing.T) {
	c := newClockModel(5*core.Second, 1000) // 1000 ppm fast
	if got := c.local(0); got != core.Time(5*core.Second) {
		t.Fatalf("local(0) = %d", got)
	}
	if got := c.local(core.Time(core.Second)); got != core.Time(6*core.Second+core.Millisecond) {
		t.Fatalf("local(1s) = %d, want 6.001s", got)
	}
	slow := newClockModel(0, -1000)
	if got := slow.local(core.Time(core.Second)); got != core.Time(core.Second-core.Millisecond) {
		t.Fatalf("slow local(1s) = %d", got)
	}
	clamped := newClockModel(0, -2*int64(Million))
	if clamped.rate != uint64(minClockRate) {
		t.Fatalf("rate not clamped: %d", clamped.rate)
	}
}

func TestClockGlobalDelayIsTightInverse(t *testing.T) {
	r := NewRand(1)
	for range 10_000 {
		c := newClockModel(drawDuration(r, 0, core.Second), r.Range(-200_000, 200_000))
		g := core.Time(r.Range(0, int64(1000*core.Second)))
		d := drawDuration(r, 1, 10*core.Second)
		dg := c.globalDelay(d)
		if c.local(g.Add(dg)) < c.local(g).Add(d) {
			t.Fatalf("rate %d: local clock not advanced by %d after %d", c.rate, d, dg)
		}
		// One nanosecond less than dg must not always suffice: dg is within
		// one nanosecond of the exact inverse.
		exact := core.Duration(int64(d) * int64(Million) / int64(c.rate))
		if dg < exact || dg > exact+1 {
			t.Fatalf("globalDelay(%d) = %d, exact %d", d, dg, exact)
		}
	}
	c := newClockModel(0, 0)
	if c.globalDelay(-5) != 0 || c.globalDelay(0) != 0 {
		t.Fatal("non-positive delay not zero")
	}
}

func TestClockJumpMovesLocalTime(t *testing.T) {
	c := newClockModel(0, 0)
	c.jump(core.Time(core.Second), -3*core.Second)
	if got := c.local(core.Time(core.Second)); got != core.Time(-2*core.Second) {
		t.Fatalf("after backward jump local = %d", got)
	}
	if got := c.local(core.Time(2 * core.Second)); got != core.Time(-core.Second) {
		t.Fatalf("one second later local = %d", got)
	}
}

func timerAt(t *testing.T, jump core.Duration) core.Time {
	t.Helper()
	log := &sinkLog{arm: []armReq{{node: core.NodeSwitch, d: core.Second, t: core.Timer{Txn: 1, Kind: core.TimerRetry}}}}
	s, m := testEngine(t, calmProfile(), log)
	runUntil(s, core.Time(100*core.Millisecond))
	if jump != 0 {
		s.jumpClock(core.NodeSwitch, jump)
		if countKind(m, core.EvClockJump, 0) != 1 || m.evs[len(m.evs)-1].Amount != core.Paise(jump) {
			t.Fatal("ClockJump event missing or wrong amount")
		}
	}
	runUntil(s, core.Time(10*core.Second))
	if len(log.timers) != 1 {
		t.Fatalf("timer fired %d times", len(log.timers))
	}
	return log.timers[0].at
}

func TestClockJumpsMoveTimers(t *testing.T) {
	base := timerAt(t, 0)
	if base != core.Time(core.Second) {
		t.Fatalf("timer without jump fired at %d", base)
	}
	if got := timerAt(t, 600*core.Millisecond); got != core.Time(400*core.Millisecond) {
		t.Fatalf("forward jump: fired at %d, want 400ms", got)
	}
	if got := timerAt(t, 2*core.Second); got != core.Time(100*core.Millisecond) {
		t.Fatalf("jump past the deadline: fired at %d, want at once (100ms)", got)
	}
	if got := timerAt(t, -500*core.Millisecond); got != core.Time(1500*core.Millisecond) {
		t.Fatalf("backward jump: fired at %d, want 1.5s", got)
	}
}

func TestClockDriftDelaysTimers(t *testing.T) {
	log := &sinkLog{arm: []armReq{{node: core.NodeSwitch, d: core.Second, t: core.Timer{Txn: 1}}}}
	s, _ := testEngine(t, calmProfile(), log)
	// Rebuild the switch clock running 10 percent slow, then re-arm.
	s.nodes[core.NodeSwitch].clock.model = newClockModel(0, -100_000)
	s.nodes[core.NodeSwitch].clock.Arm(core.Second, core.Timer{Txn: 2})
	runUntil(s, core.Time(10*core.Second))
	var at core.Time
	for _, h := range log.timers {
		if h.t.Txn == 2 {
			at = h.at
		}
	}
	want := core.Time(core.Second * 10 / 9)
	if at < want || at > want+1 {
		t.Fatalf("slow clock timer fired at %d, want about %d", at, want)
	}
}
