package sim

import "fmt"

// scheduleLate queues the landing of the late write that node n just held,
// after a delay in [1, LateMax] drawn from the storage stream.
func (s *engine) scheduleLate(n *node) {
	d := drawDuration(&s.rng.Storage, 1, max(s.prof.LateMax, 1))
	it := item{at: s.nowG.Add(d), kind: itemLateWrite, node: n.id, cause: s.seq}
	s.schedule(&it)
}

// landLate makes the oldest held late write of a node durable. The live
// actor does not see it; the node's next Recover does.
func (s *engine) landLate(it *item) {
	n := &s.nodes[it.node]
	s.cause = it.cause
	if _, err := n.store.land(); err != nil {
		s.fail(fmt.Errorf("sim: late write of %s: %w", n.id, err))
	}
}
