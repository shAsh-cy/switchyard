package psp_test

import (
	"errors"
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/psp"
)

const (
	key      = core.IdemKey(42)
	fp       = core.Fingerprint(1001)
	otherFP  = core.Fingerprint(2002)
	clientID = core.MsgID(555)
	txn      = core.TxnID(1) // first ID from coretest.IDs
)

var (
	payer = core.NewAccountID(core.BankNode(0), core.FirstCustomerAccount)
	payee = core.NewAccountID(core.BankNode(1), core.FirstCustomerAccount)
	cfg   = core.DefaultConfig()
)

type fixture struct {
	t   testing.TB
	rig *coretest.Rig
	p   *psp.PSP
}

func newFixture(t testing.TB) *fixture {
	f := &fixture{t: t, rig: coretest.NewRig(core.NodePSP, 2)}
	f.restart()
	return f
}

func (f *fixture) restart() {
	p, err := psp.New(f.rig.Env)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := p.Recover(); err != nil {
		f.t.Fatal(err)
	}
	f.p = p
}

func clientPay(id core.MsgID, fingerprint core.Fingerprint) core.Message {
	return core.Message{
		ID: id, Kind: core.MsgClientPay, From: core.NodeClient, To: core.NodePSP,
		Key: key, Fingerprint: fingerprint, Amount: 700, Payer: payer, Payee: payee, Tenant: 3,
	}
}

func statusReply(st core.PaymentStatus, step core.Step) core.Message {
	return core.Message{ID: core.MsgIDFor(txn, step), Txn: txn, Kind: core.MsgStatusReply, From: core.NodeSwitch, To: core.NodePSP, Status: st}
}

type input struct {
	name  string
	msg   core.Message
	timer core.TimerKind
}

var (
	inSame      = input{name: "ClientPay same", msg: clientPay(clientID+1, fp)}
	inOther     = input{name: "ClientPay other", msg: clientPay(clientID+2, otherFP)}
	inPending   = input{name: "PENDING", msg: statusReply(core.StatusPending, core.StepPay)}
	inCompleted = input{name: "COMPLETED", msg: statusReply(core.StatusCompleted, core.StepStatus)}
	inFailed    = input{name: "FAILED", msg: statusReply(core.StatusFailed, core.StepStatus)}
	inReversed  = input{name: "REVERSED", msg: statusReply(core.StatusReversed, core.StepPay)}
	inUnknown   = input{name: "UNKNOWN", msg: statusReply(core.StatusUnknown, core.StepStatus)}
	inDeadline  = input{name: "client deadline", timer: core.TimerClientDeadline}
	inPoll      = input{name: "poll", timer: core.TimerStatusPoll}
	inStatus    = input{name: "ClientStatus", msg: core.Message{ID: 900, Kind: core.MsgClientStatus, From: core.NodeClient, To: core.NodePSP, Key: key}}
	columns     = []input{inSame, inOther, inPending, inCompleted, inFailed, inReversed, inUnknown, inDeadline, inPoll, inStatus}
	setups      = map[core.PSPState][]input{
		core.PSPSubmitted: {},
		core.PSPPending:   {inDeadline},
		core.PSPCompleted: {inCompleted},
		core.PSPFailed:    {inFailed},
		core.PSPReversed:  {inReversed},
	}
	allStates = []core.PSPState{core.PSPSubmitted, core.PSPPending, core.PSPCompleted, core.PSPFailed, core.PSPReversed}
	terminal  = map[string]core.PSPState{inCompleted.name: core.PSPCompleted, inFailed.name: core.PSPFailed, inReversed.name: core.PSPReversed}
	statusOf  = map[core.PSPState]core.PaymentStatus{
		core.PSPSubmitted: core.StatusPending, core.PSPPending: core.StatusPending,
		core.PSPCompleted: core.StatusCompleted, core.PSPFailed: core.StatusFailed, core.PSPReversed: core.StatusReversed,
	}
)

func (f *fixture) apply(in input) {
	f.t.Helper()
	var err error
	if in.timer != core.TimerNone {
		err = f.p.Fire(core.Timer{Txn: txn, Kind: in.timer})
	} else {
		m := in.msg
		err = f.p.Handle(&m)
	}
	if err != nil {
		f.t.Fatalf("%s: %v", in.name, err)
	}
}

func (f *fixture) state() core.PSPState {
	st := core.PSPNone
	f.p.Requests(func(k core.IdemKey, _ core.Fingerprint, _ core.TxnID, s core.PSPState) {
		if k == key {
			st = s
		}
	})
	return st
}

func (f *fixture) drive(st core.PSPState) {
	f.t.Helper()
	f.apply(input{name: "first ClientPay", msg: clientPay(clientID, fp)})
	for _, in := range setups[st] {
		f.apply(in)
	}
	if f.state() != st {
		f.t.Fatalf("setup reached %s, want %s", f.state(), st)
	}
	f.rig.Reset()
}

func TestNewKey(t *testing.T) {
	f := newFixture(t)
	f.apply(input{name: "ClientPay", msg: clientPay(clientID, fp)})
	sent, armed, events := f.rig.Net.Take(), f.rig.Clock.Take(), f.rig.Obs.Take()
	if f.state() != core.PSPSubmitted || len(sent) != 1 {
		t.Fatalf("state %s sent %+v", f.state(), sent)
	}
	pay := sent[0]
	if pay.Kind != core.MsgPay || pay.ID != core.MsgIDFor(txn, core.StepPay) || pay.Txn != txn || pay.To != core.NodeSwitch ||
		pay.Key != key || pay.Fingerprint != fp || pay.Amount != 700 || pay.Payer != payer || pay.Payee != payee || pay.Tenant != 3 {
		t.Fatalf("Pay = %+v", pay)
	}
	if len(armed) != 2 || armed[0].Timer.Kind != core.TimerClientDeadline || armed[0].D != cfg.ClientDeadline ||
		armed[1].Timer.Kind != core.TimerStatusPoll || armed[1].D != cfg.PollBase/2 {
		t.Fatalf("armed = %+v", armed)
	}
	if len(events) != 1 || events[0].Kind != core.EvTransition || events[0].StateTo != core.PSPSubmitted.Code() {
		t.Fatalf("events = %+v", events)
	}
	if f.rig.Store.Updates != 1 {
		t.Fatal("record must be persisted before Pay is sent")
	}
}

func TestStateTable(t *testing.T) {
	for _, st := range allStates {
		for _, in := range columns {
			t.Run(st.String()+"/"+in.name, func(t *testing.T) {
				f := newFixture(t)
				f.drive(st)
				f.apply(in)
				checkCell(t, f, st, in)
				f.restart()
				if got, want := f.state(), f.expectState(st, in); got != want {
					t.Fatalf("after restart %s, want %s", got, want)
				}
			})
		}
	}
}

// expectState is docs/PROTOCOL.md §6 for state changes.
func (f *fixture) expectState(st core.PSPState, in input) core.PSPState {
	if st.Terminal() {
		return st
	}
	if next, ok := terminal[in.name]; ok {
		return next
	}
	if in.name == inDeadline.name {
		return core.PSPPending
	}
	return st
}

func checkCell(t *testing.T, f *fixture, st core.PSPState, in input) {
	t.Helper()
	next := f.expectState(st, in)
	if f.state() != next {
		t.Fatalf("state %s, want %s", f.state(), next)
	}
	sent, events := f.rig.Net.Take(), f.rig.Obs.Take()
	switch {
	case in.name == inSame.name || in.name == inStatus.name:
		expectClientReply(t, sent, in.msg.ID, statusOf[st], core.ReasonNone)
	case in.name == inOther.name:
		expectClientReply(t, sent, in.msg.ID, core.StatusRejected, core.ReasonIdemMismatch)
		if sent[0].Txn != 0 {
			t.Fatal("REJECTED must not name a transaction")
		}
	case next != st:
		// Deadline or terminal status: report to the client under the
		// original request ID.
		expectClientReply(t, sent, clientID, statusOf[next], core.ReasonNone)
		if len(events) != 1 || events[0].Kind != core.EvTransition || events[0].StateFrom != st.Code() {
			t.Fatalf("events %+v", events)
		}
	case st.Terminal():
		if len(sent) != 0 {
			t.Fatalf("terminal state sent %+v", sent)
		}
		if (in.timer == core.TimerNone || in.timer == core.TimerClientDeadline) &&
			(len(events) != 1 || events[0].Kind != core.EvIgnored) {
			t.Fatalf("events %+v", events)
		}
	case in.name == inUnknown.name || in.name == inPoll.name:
		if len(sent) != 1 || sent[0].Kind != core.MsgPay {
			t.Fatalf("expected Pay re-send, got %+v", sent)
		}
	default:
		if len(sent) != 0 {
			t.Fatalf("sent %+v", sent)
		}
	}
}

func expectClientReply(t *testing.T, sent []core.Message, id core.MsgID, st core.PaymentStatus, why core.Reason) {
	t.Helper()
	if len(sent) != 1 || sent[0].Kind != core.MsgClientReply || sent[0].To != core.NodeClient || sent[0].ID != id ||
		sent[0].Status != st || sent[0].Reason != why || sent[0].Key != key {
		t.Fatalf("client reply = %+v, want id %d status %s", sent, id, st)
	}
}

func TestPollAfterAcknowledge(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPSubmitted)
	f.apply(inPoll)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Kind != core.MsgPay {
		t.Fatalf("unacknowledged poll must re-send Pay: %+v", sent)
	}
	f.apply(inPending)
	f.rig.Reset()
	for i := 0; i < 3; i++ {
		f.apply(inPoll)
		sent, armed := f.rig.Net.Take(), f.rig.Clock.Take()
		if len(sent) != 1 || sent[0].Kind != core.MsgStatus || sent[0].ID != core.MsgIDFor(txn, core.StepStatus) {
			t.Fatalf("poll %d: %+v", i, sent)
		}
		if len(armed) != 1 || armed[0].Timer.Kind != core.TimerStatusPoll {
			t.Fatalf("poll %d armed %+v", i, armed)
		}
	}
	f.apply(inUnknown)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Kind != core.MsgPay {
		t.Fatalf("UNKNOWN must re-send Pay: %+v", sent)
	}
	f.apply(inPoll)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Kind != core.MsgPay {
		t.Fatalf("after UNKNOWN the poll re-sends Pay: %+v", sent)
	}
	f.apply(inCompleted)
	f.rig.Reset()
	f.apply(inPoll)
	if len(f.rig.Net.Take()) != 0 || len(f.rig.Clock.Take()) != 0 {
		t.Fatal("poll after terminal must do nothing")
	}
}

func TestRejectedCreatesNothing(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPSubmitted)
	updates := f.rig.Store.Updates
	f.apply(inOther)
	var n int
	f.p.Requests(func(_ core.IdemKey, got core.Fingerprint, _ core.TxnID, _ core.PSPState) {
		n++
		if got != fp {
			t.Fatal("fingerprint overwritten")
		}
	})
	if n != 1 || f.rig.IDs.Last != txn || f.rig.Store.Updates != updates || len(f.rig.Clock.Take()) != 0 {
		t.Fatal("REJECTED allocated, stored, or armed something")
	}
}

func TestIgnoresStaleOrForeignReplies(t *testing.T) {
	tests := []struct {
		name string
		edit func(m *core.Message)
	}{
		{"unknown txn", func(m *core.Message) { m.Txn = 9; m.ID = core.MsgIDFor(9, core.StepStatus) }},
		{"wrong msg id", func(m *core.Message) { m.ID = core.MsgIDFor(txn, core.StepReserve) }},
		{"from a bank", func(m *core.Message) { m.From = core.BankNode(0) }},
		{"rejected status", func(m *core.Message) { m.Status = core.StatusRejected }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			f.drive(core.PSPSubmitted)
			m := inCompleted.msg
			tc.edit(&m)
			if err := f.p.Handle(&m); err != nil {
				t.Fatal(err)
			}
			events := f.rig.Obs.Take()
			if f.state() != core.PSPSubmitted || len(f.rig.Net.Take()) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored {
				t.Fatalf("state %s events %+v", f.state(), events)
			}
		})
	}
}

func TestClientStatusUnknownKey(t *testing.T) {
	f := newFixture(t)
	f.apply(inStatus)
	sent := f.rig.Net.Take()
	if len(sent) != 1 || sent[0].Status != core.StatusUnknown || sent[0].ID != inStatus.msg.ID {
		t.Fatalf("reply %+v", sent)
	}
}

func TestRecoverRearms(t *testing.T) {
	for _, st := range allStates {
		f := newFixture(t)
		f.drive(st)
		f.restart()
		sent, armed := f.rig.Net.Take(), f.rig.Clock.Take()
		if st.Terminal() {
			if len(sent) != 0 || len(armed) != 0 {
				t.Fatalf("%s: terminal record re-sent or re-armed", st)
			}
			continue
		}
		if len(sent) != 1 || sent[0].Kind != core.MsgPay || sent[0].Key != key {
			t.Fatalf("%s: recover sent %+v", st, sent)
		}
		wantTimers := 1
		if st == core.PSPSubmitted {
			wantTimers = 2
		}
		if len(armed) != wantTimers {
			t.Fatalf("%s: armed %+v", st, armed)
		}
	}
}

func TestUpdateFailureEmitsNothing(t *testing.T) {
	f := newFixture(t)
	f.rig.Store.CrashNext(coretest.CrashBeforeApply)
	m := clientPay(clientID, fp)
	if err := f.p.Handle(&m); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("err = %v", err)
	}
	if len(f.rig.Net.Take()) != 0 || len(f.rig.Obs.Take()) != 0 || len(f.rig.Clock.Take()) != 0 {
		t.Fatal("failed commit emitted effects")
	}
	f.restart()
	if f.state() != core.PSPNone {
		t.Fatal("record survived a commit that did not apply")
	}
	if f.rig.IDs.Last != txn {
		t.Fatal("the failed submit consumed one TxnID")
	}
	f = newFixture(t)
	f.drive(core.PSPSubmitted)
	f.rig.Store.CrashNext(coretest.CrashBeforeApply)
	c := inCompleted.msg
	if err := f.p.Handle(&c); !errors.Is(err, core.ErrCrashed) || len(f.rig.Net.Take()) != 0 {
		t.Fatalf("terminal commit failure: %v", err)
	}
}

func TestAuthFailureIgnored(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.Auth = coretest.DenyAuth{}
	f.restart()
	m := clientPay(clientID, fp)
	if err := f.p.Handle(&m); err != nil {
		t.Fatal(err)
	}
	events := f.rig.Obs.Take()
	if f.state() != core.PSPNone || len(f.rig.Net.Take()) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored {
		t.Fatalf("events %+v", events)
	}
}

// TestTerminalOnlyFromSwitch checks that the PSP reports a terminal status
// only after receiving it in a StatusReply, never changes it afterwards, and
// answers a different fingerprint with REJECTED in every state.
func TestTerminalOnlyFromSwitch(t *testing.T) {
	rapid.Check(t, func(rt *rapid.T) {
		f := newFixture(t)
		f.apply(input{name: "first", msg: clientPay(clientID, fp)})
		var received, reported core.PaymentStatus
		steps := rapid.IntRange(1, 40).Draw(rt, "steps")
		for i := 0; i < steps; i++ {
			in := rapid.SampledFrom(columns).Draw(rt, "input")
			if rapid.IntRange(0, 9).Draw(rt, "restart") == 0 {
				f.restart()
			}
			f.apply(in)
			if in.msg.Kind == core.MsgStatusReply && in.msg.Status.Terminal() && received == core.StatusUnknown {
				received = in.msg.Status
			}
			for _, m := range f.rig.Net.Take() {
				if m.Kind != core.MsgClientReply {
					continue
				}
				if in.name == inOther.name {
					if m.Status != core.StatusRejected {
						rt.Fatalf("other fingerprint answered %s", m.Status)
					}
					continue
				}
				if !m.Status.Terminal() {
					continue
				}
				if m.Status != received || (reported != core.StatusUnknown && reported != m.Status) {
					rt.Fatalf("reported %s, received %s, earlier report %s", m.Status, received, reported)
				}
				reported = m.Status
			}
		}
	})
}

func TestPollDoesNotAllocate(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPSubmitted)
	f.rig.Env.Net = discard{}
	f.rig.Env.Observer = discard{}
	f.rig.Env.Clock = discard{}
	f.restart()
	pending := inPending.msg
	_ = f.p.Handle(&pending)
	poll := core.Timer{Txn: txn, Kind: core.TimerStatusPoll}
	if allocs := testing.AllocsPerRun(100, func() { _ = f.p.Fire(poll) }); allocs != 0 {
		t.Fatalf("poll allocates %.1f times", allocs)
	}
	if allocs := testing.AllocsPerRun(100, func() { _ = f.p.Handle(&pending) }); allocs != 0 {
		t.Fatalf("PENDING reply allocates %.1f times", allocs)
	}
}

type discard struct{}

func (discard) Send(*core.Message)            {}
func (discard) Observe(*core.Event)           {}
func (discard) Now() core.Time                { return 0 }
func (discard) Arm(core.Duration, core.Timer) {}

// zeroIDs is an IDSource that returns transaction 0.
type zeroIDs struct{}

func (zeroIDs) NextTxn() core.TxnID { return 0 }

func TestRefusesTxnZero(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.IDs = zeroIDs{}
	f.restart()
	updates := f.rig.Store.Updates
	m := clientPay(clientID, 1)
	if err := f.p.Handle(&m); !errors.Is(err, psp.ErrNoTxnID) {
		t.Fatalf("err = %v, want ErrNoTxnID", err)
	}
	if f.rig.Store.Updates != updates || len(f.rig.Net.Take()) != 0 || len(f.rig.Obs.Take()) != 0 {
		t.Fatal("a refused request persisted, sent, or observed something")
	}
}

func TestStaleClientDeadlineIgnored(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPPending)
	f.rig.Net.Take()
	f.rig.Obs.Take()
	f.apply(inDeadline)
	events := f.rig.Obs.Take()
	if len(events) != 1 || events[0].Kind != core.EvIgnored || events[0].Msg != core.MsgNone ||
		events[0].Result != core.Result(core.TimerClientDeadline) || events[0].Txn != txn {
		t.Fatalf("events %+v", events)
	}
}
