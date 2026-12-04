package sim

import (
	"encoding/binary"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// groupProfile groups up to maxInputs inputs, each group waiting up to
// window.
func groupProfile(maxInputs int64, window core.Duration) Profile {
	p := calmProfile()
	p.GroupMax = maxInputs
	p.GroupWindow = window
	return p
}

// records counts the records in a write-ahead log.
func records(w *walStore) int {
	n := 0
	for pos := 0; pos+walHeaderSize <= len(w.log); n++ {
		pos += walHeaderSize + int(binary.LittleEndian.Uint32(w.log[pos:]))
	}
	return n
}

// pingSwitch sends n pings from the PSP to the switch at the current time.
func pingSwitch(s *engine, n int) {
	for i := range n {
		s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, core.MsgID(i+1)))
	}
}

// sendsFrom counts Send events of node id.
func sendsFrom(m *fakeMonitor, id core.NodeID) int {
	n := 0
	for _, e := range m.evs {
		if e.Kind == core.EvSend && e.Node == id {
			n++
		}
	}
	return n
}

func TestGroupCommitsInputsTogether(t *testing.T) {
	log := &sinkLog{writes: true, echo: true}
	s, m := testEngine(t, groupProfile(8, 5*core.Millisecond), log)
	sw := &s.nodes[core.NodeSwitch]
	before := records(sw.store)
	pingSwitch(s, 3)
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) < 3 || records(sw.store)-before != 1 {
		t.Fatalf("handled %d messages in %d records, want 3 in 1", len(log.msgs), records(sw.store)-before)
	}
	// Every Deliver of the group precedes the first reply it sends.
	lastDeliver, firstReply := 0, len(m.evs)
	for i, e := range m.evs {
		switch {
		case e.Kind == core.EvDeliver && e.Node == core.NodeSwitch:
			lastDeliver = i
		case e.Kind == core.EvSend && e.Node == core.NodeSwitch && firstReply == len(m.evs):
			firstReply = i
		}
	}
	if sendsFrom(m, core.NodeSwitch) != 3 || lastDeliver > firstReply {
		t.Fatalf("%d replies; last deliver at %d, first reply at %d", sendsFrom(m, core.NodeSwitch), lastDeliver, firstReply)
	}
}

func TestGroupMaxSplitsGroups(t *testing.T) {
	log := &sinkLog{writes: true}
	s, _ := testEngine(t, groupProfile(2, 5*core.Millisecond), log)
	sw := &s.nodes[core.NodeSwitch]
	before := records(sw.store)
	pingSwitch(s, 3)
	runUntil(s, core.Time(core.Second))
	if got := records(sw.store) - before; len(log.msgs) != 3 || got != 2 {
		t.Fatalf("handled %d messages in %d records, want 3 in 2", len(log.msgs), got)
	}
}

func TestGroupStorageCrashDropsWholeGroup(t *testing.T) {
	log := &sinkLog{writes: true, echo: true}
	s, m := testEngine(t, groupProfile(8, 5*core.Millisecond), log)
	s.prof.StoragePPM, s.prof.BeforePPM = Million, Million
	s.prof.DowntimeMin, s.prof.DowntimeMax = 10*core.Millisecond, 10*core.Millisecond
	pingSwitch(s, 3)
	runUntil(s, core.Time(core.Second))
	sw := &s.nodes[core.NodeSwitch]
	if len(log.msgs) != 3 || countKind(m, core.EvCrash, core.FlagMidStep) != 1 {
		t.Fatalf("handled %d, %d mid-step crashes", len(log.msgs), countKind(m, core.EvCrash, core.FlagMidStep))
	}
	if sendsFrom(m, core.NodeSwitch) != 0 {
		t.Fatalf("%d replies left a group whose commit crashed", sendsFrom(m, core.NodeSwitch))
	}
	if got := snap(t, sw.store); len(got.keys) != 0 || !sw.up {
		t.Fatalf("after restart: up %v, keys %v", sw.up, got.keys)
	}
}

func TestGroupNodeCrashDropsWaitingInputs(t *testing.T) {
	log := &sinkLog{writes: true, echo: true}
	s, m := testEngine(t, groupProfile(8, 5*core.Millisecond), log)
	pingSwitch(s, 3)
	// The pings arrive after 1 ms and wait up to 5 ms for their group.
	runUntil(s, core.Time(core.Millisecond))
	sw := &s.nodes[core.NodeSwitch]
	if len(sw.grp.inbox) != 3 {
		t.Fatalf("%d inputs waiting, want 3", len(sw.grp.inbox))
	}
	s.crash(sw, 0)
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 0 || countKind(m, core.EvDrop, 0) != 3 || countKind(m, core.EvDeliver, 0) != 0 {
		t.Fatalf("handled %d, dropped %d, delivered %d",
			len(log.msgs), countKind(m, core.EvDrop, 0), countKind(m, core.EvDeliver, 0))
	}
	if !sw.up || s.q.pending != 0 {
		t.Fatalf("up %v, %d pending items", sw.up, s.q.pending)
	}
}

func TestGroupedTimersFireThroughGroups(t *testing.T) {
	arm := armReq{node: core.NodeSwitch, d: 100 * core.Millisecond, t: core.Timer{Txn: 1, Kind: core.TimerRetry}}
	log := &sinkLog{arm: []armReq{arm}}
	s, m := testEngine(t, groupProfile(8, 5*core.Millisecond), log)
	runUntil(s, core.Time(core.Second))
	if len(log.timers) != 1 || countKind(m, core.EvTimer, 0) != 1 {
		t.Fatalf("timer fired %d times", len(log.timers))
	}
	// Armed in Recover at time 0 and released with its commit; once due it
	// waits at most the group window.
	if at := log.timers[0].at; at < core.Time(100*core.Millisecond) || at > core.Time(105*core.Millisecond) {
		t.Fatalf("timer handled at %d", at)
	}
}

func TestGroupModes(t *testing.T) {
	for _, mode := range []GroupMode{GroupOn, GroupOff} {
		var events [2]uint64
		for i := range events {
			c := baseConfig(3, ProfileCrashy, newFakeMonitor())
			c.Group = mode
			res, err := Run(c)
			if err != nil {
				t.Fatal(err)
			}
			events[i] = res.Events
			if grouped := strings.Contains(res.ProfileSummary, "groups of"); grouped != (mode == GroupOn) {
				t.Fatalf("mode %d: summary %q", mode, res.ProfileSummary)
			}
		}
		if events[0] != events[1] {
			t.Fatalf("group mode %d: runs differ", mode)
		}
	}
	c := baseConfig(3, ProfileCalm, newFakeMonitor())
	c.Group = GroupOff + 1
	if _, err := Run(c); err == nil {
		t.Fatal("an unknown group mode was accepted")
	}
}
