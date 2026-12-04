package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TestCutDropsMessagesInFlight checks that a partition also loses a message
// that was already on the cut link when it started.
func TestCutDropsMessagesInFlight(t *testing.T) {
	m := newFakeMonitor()
	cfg := *baseConfig(1, ProfileCalm, m)
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	s, err := newEngine(&cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.begin()
	msg := core.Message{ID: 99, Kind: core.MsgStatus, From: core.NodePSP, To: core.NodeSwitch, Txn: 1}
	s.send(core.NodePSP, &msg)
	s.cutLink(core.NodePSP, core.NodeSwitch, 0)
	var it item
	for s.q.pop(&it) {
		if it.kind == itemDeliver && it.msg.ID == 99 {
			break
		}
	}
	if it.msg.ID != 99 {
		t.Fatal("the message was never queued")
	}
	drops := m.kinds[core.EvDrop]
	s.deliver(&it)
	last := m.evs[len(m.evs)-1]
	if m.kinds[core.EvDrop] != drops+1 || last.Kind != core.EvDrop || last.MsgID != 99 {
		t.Fatalf("last event %+v, want the in-flight message dropped", last)
	}
}
