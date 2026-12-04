package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// link is the state of one directed link.
type link struct {
	base      core.Duration // base latency
	loss      PPM
	dup       PPM
	reorder   PPM
	sent      uint64 // messages sent, numbering them per link
	delivered uint64 // highest link number delivered so far
	cut       uint8  // active partitions covering this link
}

// network holds every directed link.
type network struct {
	links [core.MaxNodes][core.MaxNodes]link
}

// Per-link scaling of the profile's rates: each link draws a factor in
// [linkScaleLo, linkScaleHi] parts per million of the profile rate.
const (
	linkScaleLo = PPM(500_000)
	linkScaleHi = PPM(1_500_000)
)

func scale(p, f PPM) PPM {
	return PPM(min(uint64(p)*uint64(f)/uint64(Million), uint64(Million)))
}

// initLinks draws every link's parameters from the network stream.
func (s *engine) initLinks() {
	r := &s.rng.Network
	p := &s.prof
	for from := range s.nNodes {
		for to := range s.nNodes {
			l := &s.net.links[from][to]
			l.base = drawDuration(r, p.LatencyMin, p.LatencyMax)
			l.loss = scale(p.LossPPM, r.PPMRange(linkScaleLo, linkScaleHi))
			l.dup = scale(p.DupPPM, r.PPMRange(linkScaleLo, linkScaleHi))
			l.reorder = scale(p.ReorderPPM, r.PPMRange(linkScaleLo, linkScaleHi))
		}
	}
}

// nodeNet is a node's core.Network.
type nodeNet struct {
	s    *engine
	node core.NodeID
}

// Send implements core.Network.
func (n *nodeNet) Send(m *core.Message) { n.s.send(n.node, m) }

// msgEvent fills the message fields of a Send, Deliver, or Drop event.
// Client messages carry the idempotency key and fingerprint in Account and
// Account2; other messages carry the payer and payee.
func (s *engine) msgEvent(kind core.EventKind, node, peer core.NodeID, m *core.Message) *core.Event {
	ev := s.newEvent(kind, node)
	ev.Peer = peer
	ev.Msg = m.Kind
	ev.MsgID = m.ID
	ev.Txn = m.Txn
	ev.Amount = m.Amount
	ev.StateFrom = core.StateCode(m.Reason)
	ev.StateTo = core.StateCode(m.Status)
	ev.Result = m.Result
	if isClientMsg(m.Kind) {
		ev.Account = core.AccountID(m.Key)
		ev.Account2 = core.AccountID(m.Fingerprint)
	} else {
		ev.Account = m.Payer
		ev.Account2 = m.Payee
	}
	return ev
}

// isClientMsg reports whether k is exchanged between the client and the PSP.
func isClientMsg(k core.MsgKind) bool {
	return k == core.MsgClientPay || k == core.MsgClientStatus || k == core.MsgClientReply
}

// send puts m on the network from node from.
func (s *engine) send(from core.NodeID, m *core.Message) {
	n := &s.nodes[from]
	if from != core.NodeClient && (!n.up || n.store.dead) {
		// A process that has crashed mid-step cannot send.
		s.emit(s.msgEvent(core.EvDrop, m.To, from, m), s.cause)
		return
	}
	s.emit(s.msgEvent(core.EvSend, from, m.To, m), s.cause)
	sendSeq := s.seq
	if int(m.To) >= s.nNodes {
		s.emit(s.msgEvent(core.EvDrop, m.To, from, m), sendSeq)
		return
	}
	l := &s.net.links[from][m.To]
	if l.cut > 0 || s.lost(l) {
		s.emit(s.msgEvent(core.EvDrop, m.To, from, m), sendSeq)
		return
	}
	l.sent++
	it := item{kind: itemDeliver, node: m.To, peer: from, msg: *m, aux: int64(l.sent), cause: sendSeq}
	s.scheduleDelivery(l, &it)
	if s.rng.Network.Chance(l.dup) {
		it.flags = core.FlagDuplicate
		s.scheduleDelivery(l, &it)
	}
}

// lost reports whether the network loses a message on l. Loss is off
// outside the fault phase.
func (s *engine) lost(l *link) bool {
	return s.faultsOn && s.rng.Network.Chance(l.loss)
}

// scheduleDelivery draws the delay of one copy and queues it.
func (s *engine) scheduleDelivery(l *link, it *item) {
	r := &s.rng.Network
	p := &s.prof
	d := l.base + drawDuration(r, 0, p.Jitter)
	if r.Chance(p.SpikePPM) {
		d += drawDuration(r, 1, p.SpikeMax)
		it.flags |= core.FlagDelayed
	}
	if r.Chance(l.reorder) {
		d += drawDuration(r, 1, p.ReorderMax)
		it.flags |= core.FlagDelayed
	}
	it.at = s.nowG.Add(d)
	s.schedule(it)
}

// deliver hands a message to its receiver, or drops it if the receiver is
// down or the link is cut: a partition loses the messages in flight on the
// link as well as new ones.
func (s *engine) deliver(it *item) {
	m := &it.msg
	n := &s.nodes[it.node]
	l := &s.net.links[it.peer][it.node]
	if (it.node != core.NodeClient && !n.up) || l.cut > 0 {
		s.emit(s.msgEvent(core.EvDrop, it.node, it.peer, m), it.cause)
		return
	}
	flags := it.flags
	if uint64(it.aux) < l.delivered {
		flags |= core.FlagReordered
	} else {
		l.delivered = uint64(it.aux)
	}
	if n.grouped() {
		it.flags = flags
		s.enqueue(n, it)
		return
	}
	ev := s.msgEvent(core.EvDeliver, it.node, it.peer, m)
	ev.Flags = flags
	s.emit(ev, it.cause)
	s.cause = s.seq
	if it.node == core.NodeClient {
		s.wl.receive(m)
		return
	}
	err := n.actor.Handle(m)
	s.afterStep(n, err)
}

// cutLink starts a partition of from->to. Overlapping partitions of one
// link are counted; only the first emits a Partition event and only the
// last heal emits a Heal event.
func (s *engine) cutLink(from, to core.NodeID, flags uint8) {
	l := &s.net.links[from][to]
	l.cut++
	if l.cut > 1 {
		return
	}
	ev := s.newEvent(core.EvPartition, from)
	ev.Peer = to
	ev.Flags = flags
	s.emit(ev, s.cause)
}

// healLink ends one partition of from->to, if it is still active.
func (s *engine) healLink(from, to core.NodeID, cause uint64) {
	l := &s.net.links[from][to]
	if l.cut == 0 {
		return
	}
	l.cut--
	if l.cut > 0 {
		return
	}
	ev := s.newEvent(core.EvHeal, from)
	ev.Peer = to
	s.emit(ev, cause)
}

// healAll ends every partition.
func (s *engine) healAll() {
	for from := range s.nNodes {
		for to := range s.nNodes {
			l := &s.net.links[from][to]
			if l.cut > 0 {
				l.cut = 1
				s.healLink(core.NodeID(from), core.NodeID(to), s.cause)
			}
		}
	}
}
