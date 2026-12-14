package runtime

import (
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TestTimingsStopAtTheDecidingCommit: after the switch's commit that
// decides the outcome, the bank's and the switch's commits run alongside
// the response and are not counted; the PSP's commit, which the response
// waits for, is.
func TestTimingsStopAtTheDecidingCommit(t *testing.T) {
	const txn core.TxnID = 7
	tm := NewTimings(4)
	parts := []drainStage{{txn: txn, queue: time.Millisecond}}
	base := time.Unix(100, 0)
	tm.recordCommit(RoleSwitch, parts, time.Millisecond, base, nil)
	tm.recordCommit(RoleBank, parts, time.Millisecond, base.Add(time.Second), nil)
	tm.recordCommit(RoleSwitch, parts, time.Millisecond, base.Add(2*time.Second), []core.TxnID{txn})
	tm.recordQueue(RoleBank, parts)
	tm.recordCommit(RoleBank, parts, time.Millisecond, base.Add(3*time.Second), nil)
	tm.recordCommit(RoleSwitch, parts, time.Millisecond, base.Add(4*time.Second), nil)
	tm.recordQueue(RolePSP, parts)
	tm.recordCommit(RolePSP, parts, time.Millisecond, base.Add(5*time.Second), nil)
	s, ok := tm.Take(txn)
	if !ok {
		t.Fatal("no stages")
	}
	if s.Commits() != 4 || !s.SwitchCommitted.Equal(base.Add(2*time.Second)) {
		t.Fatalf("commits = %d, switch committed = %s", s.Commits(), s.SwitchCommitted)
	}
	if s.Queue[RoleBank] != 0 || s.Queue[RolePSP] != time.Millisecond || s.Commit[RoleBank] != time.Millisecond {
		t.Fatalf("queue = %v, commit = %v", s.Queue, s.Commit)
	}
}

func TestDecides(t *testing.T) {
	tests := []struct {
		node     core.NodeID
		from, to core.SwitchState
		want     bool
	}{
		{core.NodeSwitch, core.SwitchInitiated, core.SwitchFailed, true},
		{core.NodeSwitch, core.SwitchInitiated, core.SwitchDebitReserved, false},
		{core.NodeSwitch, core.SwitchReversalPending, core.SwitchReversed, true},
		{core.NodePSP, core.SwitchInitiated, core.SwitchFailed, false},
	}
	for _, tt := range tests {
		e := core.Event{Kind: core.EvTransition, Node: tt.node, StateFrom: tt.from.Code(), StateTo: tt.to.Code()}
		if got := decides(&e); got != tt.want {
			t.Errorf("%s %s to %s: decides = %v", tt.node, tt.from, tt.to, got)
		}
	}
}
