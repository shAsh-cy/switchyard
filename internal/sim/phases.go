package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// emitPhase records a phase change.
func (s *engine) emitPhase(p core.Phase) {
	s.phase = p
	ev := s.newEvent(core.EvPhase, core.NodeClient)
	ev.Result = core.Result(p)
	s.emit(ev, 0)
}

// begin starts the fault phase: every node starts from empty storage, the
// workload and the enabled fault families are scheduled, and so is the end
// of the fault phase.
func (s *engine) begin() {
	s.faultsOn = true
	s.storage.on = true
	s.wl.active = true
	s.emitPhase(core.PhaseFault)
	for i := 1; i < s.nNodes && !s.done; i++ {
		n := &s.nodes[i]
		if err := s.start(n); err != nil {
			s.fail(err)
			return
		}
		s.cause = 0
		s.afterStep(n, n.actor.Recover())
	}
	s.wl.scheduleStep()
	s.initFaults()
	it := item{at: core.Time(s.cfg.FaultPhase), kind: itemPhase, aux: int64(core.PhaseHeal)}
	s.schedule(&it)
}

// phaseEvent handles a scheduled phase change.
func (s *engine) phaseEvent(p core.Phase) {
	switch p {
	case core.PhaseHeal:
		s.heal()
	case core.PhaseAudit:
		s.finish()
	case core.PhaseFault, core.PhaseQuiesce:
	}
}

// heal ends the fault phase: partitions heal, down nodes restart, and loss,
// crashes, storage faults, and clock jumps stop. Delay, reordering, and
// duplication stay on. The quiesce phase follows at once and lasts until
// the run has drained (see drained) or Liveness elapses.
func (s *engine) heal() {
	s.emitPhase(core.PhaseHeal)
	s.faultsOn = false
	s.storage.on = false
	s.wl.active = false
	s.healAll()
	s.restartDown()
	if s.done {
		return
	}
	s.emitPhase(core.PhaseQuiesce)
	it := item{at: s.nowG.Add(s.cfg.Liveness), kind: itemPhase, aux: int64(core.PhaseAudit)}
	s.schedule(&it)
}

// restartDown restarts every node that is down, in NodeID order.
func (s *engine) restartDown() {
	for i := 1; i < s.nNodes && !s.done; i++ {
		if n := &s.nodes[i]; !n.up {
			s.cause = 0
			s.restart(n)
		}
	}
}

// allUp reports whether every protocol node is up.
func (s *engine) allUp() bool {
	for i := 1; i < s.nNodes; i++ {
		if !s.nodes[i].up {
			return false
		}
	}
	return true
}

// afterDispatch runs the checks due after every dispatched event.
func (s *engine) afterDispatch() {
	if s.done || s.checkViolation() {
		return
	}
	if s.seq >= s.nextAudit {
		s.cfg.Monitor.Audit(s.views)
		s.nextAudit = s.seq + s.cfg.AuditEvery
		if s.checkViolation() {
			return
		}
	}
	if s.phase == core.PhaseQuiesce && s.drained() {
		s.finish()
		return
	}
	if s.seq >= s.cfg.MaxEvents {
		s.err = ErrMaxEvents
		s.end()
	}
}

// drained reports whether the quiesce phase may end before the liveness
// bound: every payment is settled and nothing queued can make a protocol
// node act, so no duplicate, delayed, or reordered message and no timer is
// still to come. Auditing earlier would miss the effects of those messages.
func (s *engine) drained() bool {
	return s.q.pending == 0 && s.cfg.Monitor.Settled()
}

// checkViolation ends the run at the monitor's first violation.
func (s *engine) checkViolation() bool {
	v := s.cfg.Monitor.Violation()
	if v == nil {
		v = s.clientViol
	}
	if v == nil {
		return false
	}
	s.violation = v
	ev := s.newEvent(core.EvViolation, v.Node)
	ev.Txn = v.Txn
	ev.Amount = v.Amount
	ev.Result = core.Result(v.Invariant)
	s.emit(ev, v.Seq)
	s.end()
	return true
}

// finish enters the audit phase: every node is brought up, every node's
// state rebuilt from storage must equal its live state (recheck), and the
// monitor runs the quiescence invariants.
func (s *engine) finish() {
	if s.done {
		return
	}
	s.emitPhase(core.PhaseAudit)
	s.restartDown()
	if s.done {
		return
	}
	if !s.allUp() {
		s.fail(ErrNodeDown)
		return
	}
	if err := s.recheck(); err != nil {
		s.fail(err)
		return
	}
	s.cfg.Monitor.Final(s.views)
	if s.cfg.Monitor.Violation() == nil {
		s.wl.auditTenants(s.views.PSP)
	}
	if !s.checkViolation() {
		s.end()
	}
}

// end emits the final event with the state hash and stops the loop.
func (s *engine) end() {
	var hash uint64
	if s.cfg.StateHash != nil {
		hash = s.cfg.StateHash(s.stores)
	}
	ev := s.newEvent(core.EvEnd, core.NodeClient)
	ev.Account = core.AccountID(hash)
	s.emit(ev, 0)
	s.result.StateHash = hash
	s.done = true
}
