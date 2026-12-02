package invariant

import (
	"strconv"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// reporter keeps the first violation of a run. Checkers call it only when
// they have found a violation, so building the Detail string with fmt never
// happens on the hot path.
type reporter struct {
	first *core.Violation
}

// failed reports whether a violation has been recorded.
func (r *reporter) failed() bool { return r.first != nil }

// report records v with the one-sentence detail unless an earlier violation
// exists. The invariant tag, for example "(I3)", is appended to detail.
func (r *reporter) report(v core.Violation, detail string) {
	if r.first != nil {
		return
	}
	v.Detail = detail + " (I" + strconv.Itoa(int(v.Invariant)) + ")"
	r.first = &v
}

// atEvent builds a violation exposed by event e.
func atEvent(inv core.InvariantID, e *core.Event, amount core.Paise) core.Violation {
	return core.Violation{Invariant: inv, Seq: e.Seq, Time: e.Time, Node: e.Node, Txn: e.Txn, Amount: amount}
}

// atAudit builds a violation found by a full scan after the last applied
// event.
func atAudit(inv core.InvariantID, f *facts, node core.NodeID, txn core.TxnID, amount core.Paise) core.Violation {
	return core.Violation{Invariant: inv, Seq: f.seq, Time: f.time, Node: node, Txn: txn, Amount: amount}
}

// count formats n and a noun, adding "s" unless n is 1.
func count(n int, noun string) string {
	s := strconv.Itoa(n) + " " + noun
	if n != 1 {
		s += "s"
	}
	return s
}

// accountName formats an account as "bank1/16" or "bank1/holds".
func accountName(a core.AccountID) string {
	var suffix string
	switch a.Kind() {
	case core.KindFunding:
		suffix = "funding"
	case core.KindHolds:
		suffix = "holds"
	case core.KindPayable:
		suffix = "payable"
	case core.KindReceivable:
		suffix = "receivable"
	case core.KindCustomer, core.KindReserved:
		suffix = strconv.FormatUint(a.Number(), 10)
	}
	return a.Bank().String() + "/" + suffix
}
