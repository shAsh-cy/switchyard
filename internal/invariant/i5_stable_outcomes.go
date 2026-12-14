package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// stableOutcomes checks I5: a decided status never changes, and a terminal
// status the PSP reports to its client matches the switch's decided status.
//
// The switch's status is decided once core.SwitchState.Status is terminal:
// in a terminal state, and in CREDIT_POSTED, which reports COMPLETED because
// its only exit is COMPLETED (docs/adr/0024).
type stableOutcomes struct{}

func (stableOutcomes) observe(e *core.Event, f *facts, r *reporter) {
	switch {
	case e.Kind == core.EvTransition && e.Node == core.NodeSwitch:
		checkSwitchMove(e, f.txn(e.Txn).sw, r)
	case e.Kind == core.EvTransition && e.Node == core.NodePSP:
		prev := f.txn(e.Txn).psp
		if prev.Terminal() && core.PSPState(e.StateTo) != prev {
			r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
				"PSP moved txn %d out of terminal state %s to %s", e.Txn, prev, e.StateTo))
		}
	case e.Kind == core.EvSend && e.Msg == core.MsgClientReply:
		checkClientReply(e, f, r)
	}
}

// checkSwitchMove reports a switch transition out of a terminal state, or
// one that changes a decided status.
func checkSwitchMove(e *core.Event, prev core.SwitchState, r *reporter) {
	next := core.SwitchState(e.StateTo)
	switch {
	case prev.Terminal() && next != prev:
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"Switch moved txn %d out of terminal state %s to %s", e.Txn, prev, next))
	case prev.Status().Terminal() && next.Status() != prev.Status():
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"Switch moved txn %d from %s, decided %s, to %s", e.Txn, prev, prev.Status(), next))
	}
}

// checkClientReply compares a terminal status sent to the client with the
// switch's decided status of the transaction at that moment.
func checkClientReply(e *core.Event, f *facts, r *reporter) {
	status := core.PaymentStatus(e.StateTo)
	if !status.Terminal() {
		return
	}
	sw := f.txn(e.Txn).sw
	if !sw.Status().Terminal() {
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"PSP reported %s for txn %d while the switch is at %s", status, e.Txn, sw))
	} else if sw.Status() != status {
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"PSP reported %s for txn %d but the switch decided %s at %s", status, e.Txn, sw.Status(), sw))
	}
}

func (stableOutcomes) audit(s *snapshot, f *facts, r *reporter) {
	if s.views.Switch != nil {
		auditSwitchStates(s, f, r)
	}
	if s.views.PSP != nil {
		auditPSPStates(s, f, r)
	}
}

// auditSwitchStates checks that the switch holds every transaction in the
// state its transitions ended in.
func auditSwitchStates(s *snapshot, f *facts, r *reporter) {
	listed := 0
	s.switches.each(func(id uint64, st *switchTxn) {
		if !st.seen {
			return
		}
		listed++
		t := core.TxnID(id)
		if observed := f.txn(t).sw; observed != st.state {
			r.report(atAudit(core.InvI5, f, core.NodeSwitch, t, 0), fmt.Sprintf(
				"Switch holds txn %d at %s but its transitions ended at %s", t, st.state, observed))
		}
	})
	if listed != f.switchTxns {
		r.report(atAudit(core.InvI5, f, core.NodeSwitch, 0, 0), fmt.Sprintf(
			"Switch lists %s but transitions were observed for %d", count(listed, "transaction"), f.switchTxns))
	}
}

// auditPSPStates checks the PSP's records against its transitions and its
// terminal states against the switch's decided status.
func auditPSPStates(s *snapshot, f *facts, r *reporter) {
	s.views.PSP.Requests(func(_ core.IdemKey, _ core.Fingerprint, t core.TxnID, ps core.PSPState) {
		if r.failed() || t == 0 {
			return
		}
		if observed := f.txn(t).psp; observed != ps {
			r.report(atAudit(core.InvI5, f, core.NodePSP, t, 0), fmt.Sprintf(
				"PSP holds txn %d at %s but its transitions ended at %s", t, ps, observed))
			return
		}
		if s.views.Switch == nil || !ps.Terminal() {
			return
		}
		if sw, _ := s.switchState(t); !sw.Status().Terminal() || sw.Status() != pspStatus(ps) {
			r.report(atAudit(core.InvI5, f, core.NodePSP, t, 0), fmt.Sprintf(
				"PSP holds txn %d at %s while the switch holds %s", t, ps, sw))
		}
	})
}
