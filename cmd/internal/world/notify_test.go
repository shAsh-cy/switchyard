package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// notifyTally counts what happened to the switch's terminal notifications
// (ADR 0016) in a set of recorded runs.
type notifyTally struct {
	sent, dropped, duplicated, delayed, reordered int
	// settled counts PSP terminal transitions caused by a notification,
	// polled those caused by an answer to Pay or Status.
	settled, polled int
}

func isNotification(e *core.Event) bool {
	return e.Msg == core.MsgStatusReply && e.MsgID.Step() == core.StepNotify
}

func (n *notifyTally) add(t *testing.T, file []byte) {
	t.Helper()
	d, err := trace.NewDecoder(file)
	if err != nil {
		t.Fatal(err)
	}
	delivered := make(map[uint64]bool) // Deliver seq -> carried a notification
	for e := range d.All() {
		switch {
		case e.Kind == core.EvSend && isNotification(e):
			n.sent++
		case e.Kind == core.EvDrop && isNotification(e):
			n.dropped++
		case e.Kind == core.EvDeliver && e.Node == core.NodePSP && e.Msg == core.MsgStatusReply:
			delivered[e.Seq] = isNotification(e)
			if isNotification(e) {
				n.flags(e.Flags)
			}
		case e.Kind == core.EvTransition && e.Node == core.NodePSP && core.PSPState(e.StateTo).Terminal():
			if notified, ok := delivered[e.Cause]; ok && notified {
				n.settled++
			} else if ok {
				n.polled++
			}
		}
	}
}

// flags counts the network faults marked on a delivered notification.
func (n *notifyTally) flags(f uint8) {
	for _, c := range []struct {
		bit uint8
		n   *int
	}{{core.FlagDuplicate, &n.duplicated}, {core.FlagDelayed, &n.delayed}, {core.FlagReordered, &n.reordered}} {
		if f&c.bit != 0 {
			*c.n++
		}
	}
}

// TestNotificationsMeetEveryNetworkFault runs lossy and swarm seeds and
// checks that notifications were lost, duplicated, delayed, and reordered,
// that some payments still settled by polling and most by notification,
// and that no invariant was violated.
func TestNotificationsMeetEveryNetworkFault(t *testing.T) {
	var n notifyTally
	for _, profile := range []string{"lossy", "swarm"} {
		for seed := uint64(1); seed <= 4; seed++ {
			out, err := world.Run(world.Options{Seed: seed, Profile: profile, Mode: sim.ModeRecord})
			if err != nil {
				t.Fatal(err)
			}
			if v := out.Result.Violation; v != nil {
				t.Fatalf("seed %d %s: %s", seed, profile, v.Detail)
			}
			n.add(t, out.Trace)
		}
	}
	t.Logf("%+v", n)
	if n.sent == 0 || n.dropped == 0 || n.duplicated == 0 || n.delayed == 0 || n.reordered == 0 {
		t.Fatalf("notifications did not meet every network fault: %+v", n)
	}
	if n.polled == 0 || n.settled <= n.polled {
		t.Fatalf("expected most payments to settle by notification and some by polling: %+v", n)
	}
}
