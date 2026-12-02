package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// stableOutcomes checks I5: a terminal status never changes, and a terminal
// status the PSP reports to its client matches the switch.
type stableOutcomes struct{}

func (stableOutcomes) observe(e *core.Event, f *facts, r *reporter) {
	switch {
	case e.Kind == core.EvTransition && e.Node == core.NodeSwitch:
		prev := f.txn(e.Txn).sw
		if prev.Terminal() && core.SwitchState(e.StateTo) != prev {
			r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
				"Switch moved txn %d out of terminal state %s to %s", e.Txn, prev, e.StateTo))
		}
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

// checkClientReply compares a terminal status sent to the client with the
// switch's state of the transaction at that moment.
func checkClientReply(e *core.Event, f *facts, r *reporter) {
	status := core.PaymentStatus(e.StateTo)
	if !status.Terminal() {
		return
	}
	sw := f.txn(e.Txn).sw
	if !sw.Terminal() {
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"PSP reported %s for txn %d while the switch is at %s", status, e.Txn, sw))
	} else if sw.Status() != status {
		r.report(atEvent(core.InvI5, e, 0), fmt.Sprintf(
			"PSP reported %s for txn %d but the switch ended %s", status, e.Txn, sw))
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
// terminal states against the switch.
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
		if sw, _ := s.switchState(t); !sw.Terminal() || sw.Status() != pspStatus(ps) {
			r.report(atAudit(core.InvI5, f, core.NodePSP, t, 0), fmt.Sprintf(
				"PSP holds txn %d at %s while the switch holds %s", t, ps, sw))
		}
	})
}
