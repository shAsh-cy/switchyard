package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// sinkLog records what sink actors handle, across incarnations.
type sinkLog struct {
	msgs   []core.Message
	timers []timerHit
	arm    []armReq // timers to arm in Recover, per node
	writes bool     // commit a batch in every Handle
	echo   bool     // answer every message, after its commit
}

type timerHit struct {
	node core.NodeID
	at   core.Time // global time
	t    core.Timer
}

type armReq struct {
	node core.NodeID
	d    core.Duration
	t    core.Timer
}

type sink struct {
	env   core.Env
	log   *sinkLog
	s     *engine
	batch core.Batch
}

func (k *sink) Recover() error {
	for _, a := range k.log.arm {
		if a.node == k.env.Node {
			k.env.Clock.Arm(a.d, a.t)
		}
	}
	return nil
}

func (k *sink) Handle(m *core.Message) error {
	k.log.msgs = append(k.log.msgs, *m)
	if k.log.writes {
		k.batch.Reset()
		k.batch.Put(core.Key{Space: core.SpaceInbox, ID: uint64(m.ID)}, []byte{1})
		if err := k.env.Store.Update(&k.batch); err != nil {
			return err
		}
	}
	if k.log.echo && m.Kind == core.MsgStatus {
		k.env.Net.Send(&core.Message{Kind: core.MsgStatusReply, From: k.env.Node, To: m.From, ID: m.ID})
	}
	return nil
}

func (k *sink) Fire(t core.Timer) error {
	k.log.timers = append(k.log.timers, timerHit{node: k.env.Node, at: k.s.nowG, t: t})
	return nil
}

// testEngine builds an engine with sink actors and the given profile, starts
// every node, and enables faults. The workload is not started.
func testEngine(t *testing.T, prof Profile, log *sinkLog) (*engine, *fakeMonitor) {
	t.Helper()
	m := newFakeMonitor()
	c := baseConfig(1, ProfileCalm, m)
	var s *engine
	f := func(env core.Env) (core.Actor, error) { return &sink{env: env, log: log, s: s}, nil }
	c.Roles = Roles{PSP: f, Switch: f, Bank: f}
	if err := c.resolve(); err != nil {
		t.Fatal(err)
	}
	var err error
	s, err = newEngine(c)
	if err != nil {
		t.Fatal(err)
	}
	s.prof = prof
	s.initLinks()
	s.initClocks()
	s.initGroups()
	s.faultsOn = true
	s.storage.on = true
	for i := 1; i < s.nNodes; i++ {
		n := &s.nodes[i]
		if err := s.start(n); err != nil {
			t.Fatal(err)
		}
		s.recoverActor(n)
	}
	return s, m
}

// runUntil dispatches every queued item due at or before end.
func runUntil(s *engine, end core.Time) {
	for {
		at, ok := s.q.peekTime()
		if !ok || at > end || s.done {
			s.nowG = max(s.nowG, end)
			return
		}
		s.q.pop(&s.cur)
		s.nowG = s.cur.at
		s.cause = 0
		s.dispatch(&s.cur)
	}
}

func ping(from, to core.NodeID, id core.MsgID) *core.Message {
	return &core.Message{Kind: core.MsgStatus, From: from, To: to, ID: id}
}

func calmProfile() Profile {
	return Profile{LatencyMin: core.Millisecond, LatencyMax: core.Millisecond}
}

func countKind(m *fakeMonitor, kind core.EventKind, flag uint8) int {
	n := 0
	for _, e := range m.evs {
		if e.Kind == kind && (flag == 0 || e.Flags&flag != 0) {
			n++
		}
	}
	return n
}

func TestNetworkLossDropsEverySend(t *testing.T) {
	p := calmProfile()
	p.LossPPM = Million
	log := &sinkLog{}
	s, m := testEngine(t, p, log)
	s.net.links[core.NodePSP][core.NodeSwitch].loss = Million
	for i := range 20 {
		s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, core.MsgID(i+1)))
	}
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 0 || countKind(m, core.EvDrop, 0) != 20 {
		t.Fatalf("delivered %d, drops %d", len(log.msgs), countKind(m, core.EvDrop, 0))
	}
	for i, e := range m.evs {
		if e.Kind == core.EvDrop && m.evs[i-1].Kind == core.EvSend && e.Cause != m.evs[i-1].Seq {
			t.Fatalf("drop cause %d, want its send %d", e.Cause, m.evs[i-1].Seq)
		}
	}
}

func TestNetworkLossOffOutsideFaultPhase(t *testing.T) {
	p := calmProfile()
	p.LossPPM = Million
	log := &sinkLog{}
	s, _ := testEngine(t, p, log)
	s.faultsOn = false
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 1))
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 1 {
		t.Fatalf("delivered %d after loss was switched off", len(log.msgs))
	}
}

func TestNetworkDuplicates(t *testing.T) {
	p := calmProfile()
	p.DupPPM = Million
	log := &sinkLog{}
	s, m := testEngine(t, p, log)
	s.net.links[core.NodePSP][core.NodeSwitch].dup = Million
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 1))
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 2 || countKind(m, core.EvDeliver, core.FlagDuplicate) != 1 {
		t.Fatalf("delivered %d, duplicates flagged %d", len(log.msgs), countKind(m, core.EvDeliver, core.FlagDuplicate))
	}
	var send uint64
	for _, e := range m.evs {
		if e.Kind == core.EvSend {
			send = e.Seq
		}
		if e.Kind == core.EvDeliver && e.Cause != send {
			t.Fatalf("delivery cause %d, want send %d", e.Cause, send)
		}
	}
}

func TestNetworkReorderAndDelay(t *testing.T) {
	p := calmProfile()
	p.ReorderPPM = 300_000
	p.ReorderMax = 20 * core.Millisecond
	log := &sinkLog{}
	s, m := testEngine(t, p, log)
	for i := range 200 {
		s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, core.MsgID(i+1)))
		s.nowG += core.Time(core.Millisecond)
	}
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 200 {
		t.Fatalf("delivered %d", len(log.msgs))
	}
	inversions := 0
	for i := 1; i < len(log.msgs); i++ {
		if log.msgs[i].ID < log.msgs[i-1].ID {
			inversions++
		}
	}
	reordered := countKind(m, core.EvDeliver, core.FlagReordered)
	if inversions == 0 || reordered == 0 || countKind(m, core.EvDeliver, core.FlagDelayed) == 0 {
		t.Fatalf("inversions %d, reordered %d", inversions, reordered)
	}
	// Every flagged delivery was overtaken by a message sent later.
	maxID := core.MsgID(0)
	flagged := 0
	for _, e := range m.evs {
		if e.Kind != core.EvDeliver {
			continue
		}
		if e.MsgID < maxID {
			flagged++
			if e.Flags&core.FlagReordered == 0 {
				t.Fatalf("message %d delivered after %d but not flagged", e.MsgID, maxID)
			}
		}
		maxID = max(maxID, e.MsgID)
	}
	if flagged != reordered {
		t.Fatalf("flagged %d, overtaken %d", reordered, flagged)
	}
}

func TestNetworkPartitions(t *testing.T) {
	log := &sinkLog{}
	s, m := testEngine(t, calmProfile(), log)
	s.cutLink(core.NodePSP, core.NodeSwitch, core.FlagAsymmetric)
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 1))
	s.send(core.NodeSwitch, ping(core.NodeSwitch, core.NodePSP, 2))
	runUntil(s, core.Time(core.Second))
	if len(log.msgs) != 1 || log.msgs[0].ID != 2 {
		t.Fatalf("asymmetric partition delivered %v", log.msgs)
	}
	if countKind(m, core.EvPartition, core.FlagAsymmetric) != 1 {
		t.Fatal("no asymmetric Partition event")
	}
	// A second cut of the same link is counted but not re-reported.
	s.cutLink(core.NodePSP, core.NodeSwitch, 0)
	s.healLink(core.NodePSP, core.NodeSwitch, 0)
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 3))
	if countKind(m, core.EvHeal, 0) != 0 || countKind(m, core.EvPartition, 0) != 1 {
		t.Fatal("overlapping partitions mis-reported")
	}
	s.healAll()
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 4))
	runUntil(s, core.Time(2*core.Second))
	if len(log.msgs) != 2 || log.msgs[1].ID != 4 || countKind(m, core.EvHeal, 0) != 1 {
		t.Fatalf("after heal delivered %v", log.msgs)
	}
}

func TestPartitionEventSymmetric(t *testing.T) {
	p := calmProfile()
	p.PartitionEvery = core.Second
	p.PartitionMax = core.Second
	s, m := testEngine(t, p, &sinkLog{})
	for range 50 {
		s.partitionEvent()
	}
	sym := countKind(m, core.EvPartition, 0) - countKind(m, core.EvPartition, core.FlagAsymmetric)
	if sym == 0 {
		t.Fatal("no symmetric partitions in 50 draws")
	}
	s.faultsOn = false // stop scheduling new partitions
	runUntil(s, core.Time(10*core.Second))
	for from := range s.nNodes {
		for to := range s.nNodes {
			if s.net.links[from][to].cut != 0 {
				t.Fatalf("link %d->%d still cut", from, to)
			}
		}
	}
	if countKind(m, core.EvHeal, 0) != countKind(m, core.EvPartition, 0) {
		t.Fatalf("heals %d, partitions %d", countKind(m, core.EvHeal, 0), countKind(m, core.EvPartition, 0))
	}
}

func TestDeliveryToDownNodeDropped(t *testing.T) {
	log := &sinkLog{}
	s, m := testEngine(t, calmProfile(), log)
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 1))
	s.crash(&s.nodes[core.NodeSwitch], 0)
	runUntil(s, core.Time(downtimeMin/2))
	if len(log.msgs) != 0 || countKind(m, core.EvDrop, 0) != 1 {
		t.Fatalf("delivered %d to a down node", len(log.msgs))
	}
	runUntil(s, core.Time(core.Second))
	if countKind(m, core.EvRestart, 0) != 1 || !s.nodes[core.NodeSwitch].up {
		t.Fatal("node did not restart")
	}
}

func TestStaleTimersDroppedAfterCrash(t *testing.T) {
	log := &sinkLog{arm: []armReq{{node: core.NodeSwitch, d: 500 * core.Millisecond, t: core.Timer{Txn: 1, Kind: core.TimerRetry}}}}
	s, _ := testEngine(t, calmProfile(), log)
	// The restarted incarnation arms its own timer in Recover; only that one
	// may fire.
	s.crash(&s.nodes[core.NodeSwitch], 0)
	runUntil(s, core.Time(5*core.Second))
	if len(log.timers) != 1 {
		t.Fatalf("timers fired %d times, want 1 (the new incarnation's)", len(log.timers))
	}
	if log.timers[0].at < core.Time(downtimeMin+500*core.Millisecond) {
		t.Fatalf("timer fired at %d, before the restarted incarnation armed it", log.timers[0].at)
	}
}

func TestMidStepStorageCrash(t *testing.T) {
	p := calmProfile()
	p.StoragePPM = Million
	p.TornPPM = Million
	p.DowntimeMin = 10 * core.Millisecond
	p.DowntimeMax = 10 * core.Millisecond
	log := &sinkLog{writes: true}
	s, m := testEngine(t, p, log)
	s.send(core.NodePSP, ping(core.NodePSP, core.NodeSwitch, 1))
	runUntil(s, core.Time(core.Second))
	if countKind(m, core.EvCrash, core.FlagMidStep|core.FlagTorn) != 1 {
		t.Fatalf("crash events %d", countKind(m, core.EvCrash, 0))
	}
	n := &s.nodes[core.NodeSwitch]
	if !n.up || countKind(m, core.EvRestart, 0) != 1 {
		t.Fatal("node did not restart after a torn write")
	}
	if got := snap(t, n.store); len(got.keys) != 0 {
		t.Fatalf("torn batch visible after recovery: %v", got.keys)
	}
}

func TestSendAfterCrashedUpdateDropped(t *testing.T) {
	p := calmProfile()
	p.StoragePPM = Million
	p.BeforePPM = Million
	s, m := testEngine(t, p, &sinkLog{})
	n := &s.nodes[core.NodeSwitch]
	var b core.Batch
	b.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte{1})
	if err := n.store.Update(&b); err == nil {
		t.Fatal("Update did not crash")
	}
	// An actor that ignored the error and sent anyway must not reach the
	// network.
	s.send(core.NodeSwitch, ping(core.NodeSwitch, core.NodePSP, 1))
	if countKind(m, core.EvSend, 0) != 0 || countKind(m, core.EvDrop, 0) != 1 {
		t.Fatal("send from a crashed step reached the network")
	}
}
