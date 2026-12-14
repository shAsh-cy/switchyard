package trace_test

import (
	"math"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

func TestDescribeEveryKind(t *testing.T) {
	want := []string{
		"#1 0.000000s client Phase fault",
		"#2 0.000000s bank1 Posting txn 0 OpenAccount 10000.00 INR bank1/funding -> bank1/16",
		"#3 0.001000s client Send ClientPay to psp, txn 0, amount 500.00 INR, key 4277009102, fingerprint 12648430",
		"#4 0.002000s psp Deliver ClientPay from client, txn 0 [duplicate, delayed, reordered]",
		"#5 0.002000s psp Transition txn 7 NONE -> PSP_SUBMITTED",
		"#6 0.002000s psp Send Pay to switch, txn 7, amount 500.00 INR, bank1/16 -> bank2/17",
		"#7 0.003000s switch Drop Pay from psp, txn 7",
		"#8 0.004000s psp Timer Retry, txn 7",
		"#9 0.005000s bank1 Posting txn 7 DebitReserve 500.00 INR bank1/16 -> bank1/holds",
		"#10 0.005000s bank1 Send ReserveReply to switch, txn 7, amount 500.00 INR, result RESERVED",
		"#11 0.006000s switch Ignored ReserveReply from bank1, txn 7, result DECLINED",
		"#12 0.007000s switch Crash [torn, mid-step]",
		"#13 0.008000s switch Restart",
		"#14 0.009000s switch Partition to bank2 [asymmetric]",
		"#15 0.010000s bank2 ClockJump by -0.250000s",
		"#16 0.011000s switch Heal to bank2",
		"#17 0.012000s switch Transition txn 7 REVERSAL_PENDING -> DEBIT_RESERVED",
		"#18 0.012000s switch Violation I5 stable outcomes, txn 7, amount 500.00 INR",
		"#19 0.013000s bank1 Prune txn 7, held DEBIT_COMMITTED",
		"#20 0.014000s client End state hash 0x8badf00d12345678",
	}
	events := allKindsEvents()
	for i := range events {
		if got := trace.Describe(&events[i]); got != want[i] {
			t.Errorf("event %d:\n got %q\nwant %q", i+1, got, want[i])
		}
	}
}

func TestDescribeStatusReply(t *testing.T) {
	e := core.Event{Seq: 3, Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeClient, Msg: core.MsgClientReply,
		Txn: 9, Account: 5, Account2: 6, StateFrom: core.StateCode(core.ReasonIdemMismatch),
		StateTo: core.StateCode(core.StatusRejected)}
	want := "#3 0.000000s psp Send ClientReply to client, txn 9, key 5, fingerprint 6, status REJECTED, reason IDEMPOTENCY_MISMATCH"
	if got := trace.Describe(&e); got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
	if got := trace.Describe(&core.Event{Seq: 1, Kind: 99}); got != "#1 0.000000s client UNKNOWN" {
		t.Fatalf("unknown kind: %q", got)
	}
}

// TestDescribeNotificationAndStaleTimer covers the switch's unsolicited
// terminal StatusReply, an ignored stale deadline, and a genesis posting.
func TestDescribeNotificationAndStaleTimer(t *testing.T) {
	notify := core.Event{Seq: 4, Kind: core.EvSend, Node: core.NodeSwitch, Peer: core.NodePSP, Msg: core.MsgStatusReply,
		Txn: 9, MsgID: core.MsgIDFor(9, core.StepNotify), StateTo: core.StateCode(core.StatusCompleted)}
	stale := core.IgnoredTimer(core.NodeSwitch, core.Timer{Txn: 9, Kind: core.TimerCreditDeadline})
	stale.Seq = 5
	genesis := core.Event{Seq: 2, Kind: core.EvPosting, Node: core.BankNode(0), Amount: 100,
		Account: core.NewAccountID(core.BankNode(0), core.AcctFunding), Account2: core.NewAccountID(core.BankNode(0), 16)}
	for e, want := range map[*core.Event]string{
		&genesis: "#2 0.000000s bank1 Posting txn 0 genesis 1.00 INR bank1/funding -> bank1/16",
		&notify:  "#4 0.000000s switch Send StatusReply to psp, txn 9, status COMPLETED, unsolicited",
		&stale:   "#5 0.000000s switch Ignored CreditDeadline timer, txn 9",
	} {
		if got := trace.Describe(e); got != want {
			t.Errorf("got  %q\nwant %q", got, want)
		}
	}
}

func TestFormatTime(t *testing.T) {
	cases := map[core.Time]string{
		0: "0.000000s", 1500000: "0.001500s", 2_000_000_001: "2.000000s", -1: "-0.000000s",
		math.MinInt64: "-9223372036.854775s",
	}
	for in, want := range cases {
		if got := trace.FormatTime(in); got != want {
			t.Errorf("FormatTime(%d) = %q, want %q", in, got, want)
		}
	}
}

func TestAccountName(t *testing.T) {
	cases := map[core.AccountID]string{
		core.NewAccountID(3, 16):                  "bank1/16",
		core.NewAccountID(4, core.AcctHolds):      "bank2/holds",
		core.NewAccountID(3, core.AcctFunding):    "bank1/funding",
		core.NewAccountID(3, core.AcctPayable):    "bank1/payable",
		core.NewAccountID(3, core.AcctReceivable): "bank1/receivable",
		core.NewAccountID(3, 9):                   "bank1/9",
		core.NewAccountID(core.NodeSwitch, 1<<40): "switch/1099511627776",
	}
	for a, want := range cases {
		if got := trace.AccountName(a); got != want {
			t.Errorf("AccountName(%#x) = %q, want %q", uint64(a), got, want)
		}
	}
}
