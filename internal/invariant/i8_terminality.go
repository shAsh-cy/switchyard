package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// terminality checks I8 at quiescence: every transaction is terminal at the
// switch and the PSP agrees. Final is called when the run ends; payments
// that are still unsettled then mean the liveness bound was exceeded.
type terminality struct{}

func (terminality) final(s *snapshot, f *facts, r *reporter) {
	if f.unsettled > 0 {
		reportUnsettled(f, r)
		return
	}
	if s.views.Switch != nil {
		s.switches.each(func(id uint64, st *switchTxn) {
			if st.seen && !st.state.Terminal() {
				r.report(atAudit(core.InvI8, f, core.NodeSwitch, core.TxnID(id), 0), fmt.Sprintf(
					"Txn %d is %s at the switch at quiescence", id, st.state))
			}
		})
	}
	if s.views.PSP != nil {
		s.views.PSP.Requests(func(_ core.IdemKey, _ core.Fingerprint, t core.TxnID, ps core.PSPState) {
			if t != 0 && !ps.Terminal() {
				r.report(atAudit(core.InvI8, f, core.NodePSP, t, 0), fmt.Sprintf(
					"Txn %d is %s at the PSP at quiescence", t, ps))
			}
		})
	}
}

// reportUnsettled names the lowest unsettled transaction.
func reportUnsettled(f *facts, r *reporter) {
	var first core.TxnID
	var fact txnFact
	f.txns.each(func(id uint64, t *txnFact) {
		if t.open && first == 0 {
			first, fact = core.TxnID(id), *t
		}
	})
	r.report(atAudit(core.InvI8, f, core.NodeSwitch, first, 0), fmt.Sprintf(
		"Liveness bound exceeded: %s not settled; txn %d is %s at the switch and %s at the PSP",
		count(f.unsettled, "payment"), first, fact.sw, fact.psp))
}
