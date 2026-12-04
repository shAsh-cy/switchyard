package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// storageFaults decides storage crashes from the storage-fault stream. It is
// shared by every node's store and is active only in the fault phase.
type storageFaults struct {
	r  *Rand
	p  *Profile
	on bool
}

// draw implements walFaults.
func (f *storageFaults) draw(recordLen int) walFault {
	if !f.on || f.p.StoragePPM == 0 || !f.r.Chance(f.p.StoragePPM) {
		return walFault{}
	}
	pick := PPM(f.r.Below(uint64(Million)))
	switch {
	case pick < f.p.TornPPM && recordLen > 1:
		return walFault{mode: crashTorn, keep: int(f.r.Range(1, int64(recordLen-1)))}
	case pick < f.p.TornPPM+f.p.BeforePPM:
		return walFault{mode: crashBefore}
	case pick < f.p.TornPPM+f.p.BeforePPM+f.p.LatePPM:
		return walFault{mode: crashLate}
	}
	return walFault{mode: crashAfter}
}

// interval draws the time to the next occurrence of a fault whose mean
// interval is every: uniform in [every/2, 3*every/2].
func interval(r *Rand, every core.Duration) core.Duration {
	const halves = 3
	return drawDuration(r, every/2, every*halves/2)
}

// scheduleFault queues the next fault of kind if its family is on.
func (s *engine) scheduleFault(kind itemKind, r *Rand, every core.Duration) {
	if every <= 0 || !s.faultsOn {
		return
	}
	it := item{at: s.nowG.Add(interval(r, every)), kind: kind}
	s.schedule(&it)
}

// initFaults schedules the first fault of every enabled family.
func (s *engine) initFaults() {
	s.scheduleFault(itemCrash, &s.rng.NodeFaults, s.prof.CrashEvery)
	s.scheduleFault(itemPartition, &s.rng.Network, s.prof.PartitionEvery)
	s.scheduleFault(itemClockJump, &s.rng.Clocks, s.prof.JumpEvery)
}

// protocolNode draws one of the PSP, switch, and bank nodes.
func (s *engine) protocolNode(r *Rand) core.NodeID {
	return core.NodeID(r.Range(int64(core.NodePSP), int64(s.nNodes-1)))
}

// crashEvent crashes a random node at an event boundary.
func (s *engine) crashEvent() {
	if !s.faultsOn {
		return
	}
	n := &s.nodes[s.protocolNode(&s.rng.NodeFaults)]
	if n.up {
		s.crash(n, 0)
	}
	s.scheduleFault(itemCrash, &s.rng.NodeFaults, s.prof.CrashEvery)
}

// partitionEvent cuts a random link, in one or both directions, and
// schedules its heal.
func (s *engine) partitionEvent() {
	if !s.faultsOn {
		return
	}
	r := &s.rng.Network
	a := core.NodeID(r.Below(uint64(s.nNodes)))
	b := core.NodeID(r.Below(uint64(s.nNodes - 1)))
	if b >= a {
		b++
	}
	until := s.nowG.Add(drawDuration(r, 1, s.prof.PartitionMax))
	if r.Chance(s.prof.AsymmetricPPM) {
		s.partition(a, b, core.FlagAsymmetric, until)
	} else {
		s.partition(a, b, 0, until)
		s.partition(b, a, 0, until)
	}
	s.scheduleFault(itemPartition, r, s.prof.PartitionEvery)
}

// partition cuts from->to until the given time.
func (s *engine) partition(from, to core.NodeID, flags uint8, until core.Time) {
	s.cutLink(from, to, flags)
	it := item{at: until, kind: itemHeal, node: from, peer: to, cause: s.seq}
	s.schedule(&it)
}

// initClocks gives every node a clock offset and drift.
func (s *engine) initClocks() {
	r := &s.rng.Clocks
	for i := range s.nNodes {
		n := &s.nodes[i]
		offset := drawDuration(r, 0, s.prof.OffsetMax)
		drift := r.Range(-s.prof.DriftMaxPPM, s.prof.DriftMaxPPM)
		n.clock = nodeClock{model: newClockModel(offset, drift), sched: s, node: n.id}
	}
}

// clockJumpEvent jumps a random node's clock forwards or backwards and moves
// its pending timers accordingly.
func (s *engine) clockJumpEvent() {
	if !s.faultsOn {
		return
	}
	r := &s.rng.Clocks
	id := s.protocolNode(r)
	j := drawDuration(r, 1, s.prof.JumpMax)
	if r.Chance(Million / 2) {
		j = -j
	}
	s.jumpClock(id, j)
	s.scheduleFault(itemClockJump, r, s.prof.JumpEvery)
}

// jumpClock moves node id's clock by j at the current time.
func (s *engine) jumpClock(id core.NodeID, j core.Duration) {
	s.nodes[id].clock.model.jump(s.nowG, j)
	ev := s.newEvent(core.EvClockJump, id)
	ev.Amount = core.Paise(j)
	s.emit(ev, s.cause)
	s.retimeTimers(id)
}
