package trace

import (
	"strconv"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Human-readable descriptions of events, for timelines and causal chains.
// They allocate and are meant for output, never for the simulation hot path.

// microDigits is the number of fractional digits FormatTime prints.
const microDigits = 6

// FormatTime formats virtual nanoseconds as seconds with microsecond
// precision, for example "1.500000s".
func FormatTime(t core.Time) string {
	sign := ""
	u := uint64(t)
	if t < 0 {
		sign, u = "-", uint64(-(t+1))+1
	}
	sec := uint64(core.Second)
	micros := strconv.FormatUint(u%sec/uint64(core.Microsecond), 10)
	return sign + strconv.FormatUint(u/sec, 10) + "." + strings.Repeat("0", microDigits-len(micros)) + micros + "s"
}

// AccountName formats an account as "bank1/16" or "bank1/holds".
func AccountName(a core.AccountID) string {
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

// Describe returns a one-line description of e, for example
// "#42 0.001500s bank1 Posting txn 7 DebitReserve 500.00 INR bank1/16 -> bank1/holds".
func Describe(e *core.Event) string {
	head := "#" + strconv.FormatUint(e.Seq, 10) + " " + FormatTime(e.Time) + " " + e.Node.String() + " " + e.Kind.String()
	describe := describers[e.Kind]
	if describe == nil {
		return head
	}
	if detail := describe(e); detail != "" {
		return head + " " + detail
	}
	return head
}

// describers formats the kind-specific fields of each event kind.
var describers = [256]func(e *core.Event) string{
	core.EvTransition: func(e *core.Event) string {
		return txnPart(e) + " " + e.StateFrom.String() + " -> " + e.StateTo.String()
	},
	core.EvPosting: func(e *core.Event) string {
		step := e.Msg.String()
		if e.Msg == core.MsgNone {
			step = "genesis" // an opening balance posted at the first start
		}
		return txnPart(e) + " " + step + " " + e.Amount.String() + " INR " +
			AccountName(e.Account) + " -> " + AccountName(e.Account2)
	},
	core.EvIgnored: func(e *core.Event) string {
		if e.Msg == core.MsgNone {
			// A stale deadline (core.IgnoredTimer): Result holds the timer kind.
			return core.TimerKind(e.Result).String() + " timer, " + txnPart(e)
		}
		return messagePart(e, "from") + resultPart(e)
	},
	core.EvPrune:   describePrune,
	core.EvSend:    describeSend,
	core.EvDeliver: func(e *core.Event) string { return messagePart(e, "from") + flagsPart(e.Flags) },
	core.EvDrop:    func(e *core.Event) string { return messagePart(e, "from") },
	core.EvTimer: func(e *core.Event) string {
		return core.TimerKind(e.Result).String() + ", " + txnPart(e)
	},
	core.EvCrash:     func(e *core.Event) string { return strings.TrimPrefix(flagsPart(e.Flags), " ") },
	core.EvPartition: func(e *core.Event) string { return "to " + e.Peer.String() + flagsPart(e.Flags) },
	core.EvHeal:      func(e *core.Event) string { return "to " + e.Peer.String() },
	core.EvClockJump: func(e *core.Event) string { return "by " + FormatTime(core.Time(e.Amount)) },
	core.EvPhase:     func(e *core.Event) string { return core.Phase(e.Result).String() },
	core.EvViolation: func(e *core.Event) string {
		return core.InvariantID(e.Result).String() + ", " + txnPart(e) + ", amount " + e.Amount.String() + " INR"
	},
	core.EvEnd: func(e *core.Event) string {
		return "state hash 0x" + strconv.FormatUint(uint64(e.Account), 16)
	},
}

// describePrune names the pruned transaction and the states its record
// held: one state for the switch or the PSP, and the debit side, the
// credit side, or both for a bank.
func describePrune(e *core.Event) string {
	var held []string
	for _, st := range [...]core.StateCode{e.StateFrom, e.StateTo} {
		if st != 0 {
			held = append(held, st.String())
		}
	}
	return txnPart(e) + ", held " + strings.Join(held, " and ")
}

func txnPart(e *core.Event) string { return "txn " + strconv.FormatUint(uint64(e.Txn), 10) }

// messagePart names a message and its peer, for example
// "ReserveReply from bank1, txn 7".
func messagePart(e *core.Event, direction string) string {
	return e.Msg.String() + " " + direction + " " + e.Peer.String() + ", " + txnPart(e)
}

func resultPart(e *core.Event) string {
	if e.Result == core.ResultNone {
		return ""
	}
	return ", result " + e.Result.String()
}

// clientKinds carry an idempotency key and fingerprint in the account fields.
var clientKinds = [256]bool{core.MsgClientPay: true, core.MsgClientStatus: true, core.MsgClientReply: true}

// statusKinds carry a payment status in StateTo.
var statusKinds = [256]bool{core.MsgClientReply: true, core.MsgStatusReply: true}

func describeSend(e *core.Event) string {
	var b strings.Builder
	b.WriteString(messagePart(e, "to"))
	if e.Amount != 0 {
		b.WriteString(", amount " + e.Amount.String() + " INR")
	}
	if clientKinds[e.Msg] {
		b.WriteString(", key " + strconv.FormatUint(uint64(e.Account), 10) +
			", fingerprint " + strconv.FormatUint(uint64(e.Account2), 10))
	} else if e.Account != 0 || e.Account2 != 0 {
		b.WriteString(", " + AccountName(e.Account) + " -> " + AccountName(e.Account2))
	}
	b.WriteString(resultPart(e))
	if statusKinds[e.Msg] {
		b.WriteString(", status " + core.PaymentStatus(e.StateTo).String())
	}
	if e.Msg == core.MsgStatusReply && e.MsgID.Step() == core.StepNotify {
		b.WriteString(", unsolicited")
	}
	if reason := core.Reason(e.StateFrom); reason != core.ReasonNone {
		b.WriteString(", reason " + reason.String())
	}
	return b.String()
}

// flagNames names the event flags in bit order.
var flagNames = [...]struct {
	bit  uint8
	name string
}{
	{core.FlagDuplicate, "duplicate"},
	{core.FlagDelayed, "delayed"},
	{core.FlagReordered, "reordered"},
	{core.FlagTorn, "torn"},
	{core.FlagMidStep, "mid-step"},
	{core.FlagAsymmetric, "asymmetric"},
}

func flagsPart(flags uint8) string {
	var names []string
	for _, f := range flagNames {
		if flags&f.bit != 0 {
			names = append(names, f.name)
		}
	}
	if len(names) == 0 {
		return ""
	}
	return " [" + strings.Join(names, ", ") + "]"
}
