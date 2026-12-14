package sim

import (
	"github.com/shAsh-cy/switchyard/internal/core"
)

// initialQueueCap is the starting capacity of the event queue. It grows by
// doubling if a run needs more.
const initialQueueCap = 4096

// engine is the state of one run. Run creates one per call and shares
// nothing between calls, so runs may proceed in parallel goroutines.
type engine struct {
	cfg      *Config
	prof     Profile
	protocol core.Config // timeouts given to actors, after profile scaling
	rng      *Streams
	q        queue
	cur      item       // the item being dispatched
	ev       core.Event // scratch for events the simulator emits
	actorEv  core.Event // scratch for events actors emit
	nowG     core.Time  // global virtual time
	seq      uint64     // Seq of the last stamped event
	cause    uint64     // Seq of the event being handled
	phase    core.Phase
	faultsOn bool // fault families active (fault phase only)

	nodes    [core.MaxNodes]node
	nNodes   int
	net      network
	wl       workload
	storage  storageFaults
	ids      txnCounter
	genesis  core.Genesis
	views    Views
	stores   []core.Storage
	recorder core.Observer // nil unless ModeRecord

	nextAudit uint64
	done      bool
	err       error
	violation *core.Violation
	// clientViol is an I10 violation that the workload found.
	clientViol *core.Violation
	result     Result
}

// Observe is the stamping observer handed to actors. It copies e, stamps
// Seq, Time, and Cause, and forwards it. The cause is the event being
// handled, unless e already names one: a group stamps its staged events
// with the input of the step that staged them (group.go).
func (s *engine) Observe(e *core.Event) {
	s.actorEv = *e
	cause := s.cause
	if e.Cause != 0 {
		cause = e.Cause
	}
	s.emit(&s.actorEv, cause)
}

// emit stamps ev and feeds it to the monitor and, in record mode, the
// recorder.
func (s *engine) emit(ev *core.Event, cause uint64) {
	s.seq++
	ev.Seq = s.seq
	ev.Time = s.nowG
	ev.Cause = cause
	s.cfg.Monitor.Observe(ev)
	if s.recorder != nil {
		s.recorder.Observe(ev)
	}
}

// newEvent clears the scratch event and sets its kind and node.
func (s *engine) newEvent(kind core.EventKind, node core.NodeID) *core.Event {
	s.ev = core.Event{Kind: kind, Node: node}
	return &s.ev
}

// now implements timerScheduler.
func (s *engine) now() core.Time { return s.nowG }

// schedule queues it.
func (s *engine) schedule(it *item) { s.q.push(it) }

// scheduleItem implements clientEnv.
func (s *engine) scheduleItem(it item) { s.q.push(&it) }

// loop dispatches events until the run ends.
func (s *engine) loop() {
	for !s.done {
		if !s.q.pop(&s.cur) {
			// The quiesce deadline is always queued, so an empty queue
			// means the run ended without reaching it.
			s.finish()
			return
		}
		s.nowG = s.cur.at
		s.cause = 0
		s.dispatch(&s.cur)
		s.afterDispatch()
	}
}

// dispatch handles one item.
func (s *engine) dispatch(it *item) {
	switch it.kind {
	case itemDeliver:
		s.deliver(it)
	case itemTimer:
		s.fireTimer(it)
	case itemCrash:
		s.crashEvent()
	case itemRestart:
		s.restartEvent(it)
	case itemPartition:
		s.partitionEvent()
	case itemHeal:
		s.healLink(it.node, it.peer, it.cause)
	case itemClockJump:
		s.clockJumpEvent()
	case itemWorkload:
		s.wl.step()
	case itemClientRetry:
		if it.aux == retryOpen {
			s.wl.retryOpenReq(int(it.aux2))
		} else {
			s.wl.retry(int(it.aux2))
		}
	case itemPhase:
		s.phaseEvent(core.Phase(it.aux))
	case itemLateWrite:
		s.landLate(it)
	case itemDrain:
		s.drainEvent(it)
	case itemNone:
	}
}

// newEngine builds the run state for a resolved config.
func newEngine(cfg *Config) (*engine, error) {
	s := &engine{cfg: cfg, rng: NewStreams(cfg.Seed), q: newQueue(initialQueueCap)}
	prof, err := NewProfile(cfg.Profile, &s.rng.Swarm, &s.rng.Group)
	if err != nil {
		return nil, err
	}
	switch cfg.Group {
	case GroupOn:
		if !prof.Grouped() {
			prof.DrawGroup(&s.rng.Group)
		}
	case GroupOff:
		prof.GroupMax, prof.GroupWindow = 0, 0
	case GroupProfile:
	}
	if cfg.StorageFaults == StorageFaultsBeforeCommit {
		// Every storage fault becomes a crash before the write. The
		// digest below covers the change, so a trace records it.
		prof.TornPPM, prof.BeforePPM, prof.LatePPM = 0, Million, 0
	}
	s.prof = prof
	s.protocol = cfg.Protocol
	if !cfg.protocolExplicit {
		s.protocol = prof.Timeouts(cfg.Protocol)
	}
	if s.protocol.Retention == 0 {
		s.protocol.Retention = prof.RetentionWindow(s.protocol)
	}
	s.result.ProfileDigest = prof.Digest()
	s.result.ProfileSummary = prof.Summary()
	if cfg.Mode == ModeRecord {
		s.recorder = cfg.Recorder
	}
	s.nNodes = int(core.FirstBank) + cfg.Banks
	s.nextAudit = cfg.AuditEvery
	s.storage = storageFaults{r: &s.rng.Storage, p: &s.prof}
	s.wl = workload{env: s, r: &s.rng.Workload, banks: cfg.Banks, perBank: cfg.AccountsPerBank, limit: cfg.Payments}
	if s.protocol.Retention > 0 {
		s.wl.horizon = clientRetryAfter
	}
	s.genesis = s.wl.genesis()
	s.views.Banks = make([]core.BankView, cfg.Banks)
	s.stores = make([]core.Storage, s.nNodes)
	for i := range s.nNodes {
		n := &s.nodes[i]
		n.id = core.NodeID(i)
		n.factory = s.factory(n.id)
		n.store = newWALStore(&s.storage, cfg.Mut, s)
		n.link = nodeNet{s: s, node: n.id}
		s.stores[i] = n.store
	}
	if err := s.plugStores(); err != nil {
		return nil, err
	}
	s.initGroups()
	s.initClocks()
	s.initLinks()
	return s, nil
}

// factory returns the actor constructor of node id, or nil for the client.
func (s *engine) factory(id core.NodeID) core.Factory {
	switch {
	case id == core.NodePSP:
		return s.cfg.Roles.PSP
	case id == core.NodeSwitch:
		return s.cfg.Roles.Switch
	case id.IsBank():
		return s.cfg.Roles.Bank
	}
	return nil
}

// sendClient implements clientEnv.
func (s *engine) sendClient(m *core.Message) { s.send(core.NodeClient, m) }

// clientViolation implements clientEnv. The violation is exposed by the
// event being handled.
func (s *engine) clientViolation(node core.NodeID, amount core.Paise, detail string) {
	if s.clientViol == nil {
		s.clientViol = &core.Violation{
			Invariant: core.InvI10, Seq: s.seq, Time: s.nowG, Node: node, Amount: amount,
			Detail: detail + " (I10)",
		}
	}
}

// clientViolationTxn implements clientEnv for the final audit.
func (s *engine) clientViolationTxn(txn core.TxnID, detail string) {
	if s.clientViol == nil {
		s.clientViol = &core.Violation{
			Invariant: core.InvI10, Seq: s.seq, Time: s.nowG, Node: core.NodePSP, Txn: txn,
			Detail: detail + " (I10)",
		}
	}
}
