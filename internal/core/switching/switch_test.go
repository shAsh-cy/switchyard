package switching_test

import (
	"errors"
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/switching"
)

var (
	txn       = core.TxnID(5)
	remitter  = core.BankNode(0)
	benef     = core.BankNode(1)
	payer     = core.NewAccountID(remitter, core.FirstCustomerAccount)
	payee     = core.NewAccountID(benef, core.FirstCustomerAccount)
	amount    = core.Paise(1_000)
	cfg       = core.DefaultConfig()
	allStates = []core.SwitchState{
		core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditUncertain, core.SwitchCreditPosted,
		core.SwitchReversalPending, core.SwitchCompleted, core.SwitchFailed, core.SwitchReversed,
	}
)

type fixture struct {
	t   testing.TB
	rig *coretest.Rig
	s   *switching.Switch
}

func newFixture(t testing.TB) *fixture {
	f := &fixture{t: t, rig: coretest.NewRig(core.NodeSwitch, 2)}
	f.restart()
	return f
}

func (f *fixture) restart() {
	s, err := switching.New(f.rig.Env)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := s.Recover(); err != nil {
		f.t.Fatal(err)
	}
	f.s = s
}

func pay() core.Message {
	return core.Message{
		ID: core.MsgIDFor(txn, core.StepPay), Txn: txn, Kind: core.MsgPay, From: core.NodePSP, To: core.NodeSwitch,
		Amount: amount, Payer: payer, Payee: payee, Key: 9, Fingerprint: 10,
	}
}

func status() core.Message {
	return core.Message{ID: core.MsgIDFor(txn, core.StepStatus), Txn: txn, Kind: core.MsgStatus, From: core.NodePSP, To: core.NodeSwitch}
}

var replySteps = map[core.MsgKind]struct {
	step core.Step
	from core.NodeID
}{
	core.MsgReserveReply: {core.StepReserve, remitter},
	core.MsgCommitReply:  {core.StepCommit, remitter},
	core.MsgVoidReply:    {core.StepVoid, remitter},
	core.MsgCreditReply:  {core.StepCredit, benef},
	core.MsgCancelReply:  {core.StepCancel, benef},
}

func reply(kind core.MsgKind, r core.Result) core.Message {
	rs := replySteps[kind]
	return core.Message{ID: core.MsgIDFor(txn, rs.step), Txn: txn, Kind: kind, From: rs.from, To: core.NodeSwitch, Result: r}
}

// input is one column of the switch state table.
type input struct {
	name  string
	msg   core.Message
	timer core.TimerKind
}

var (
	inReserved   = input{name: "RESERVED", msg: reply(core.MsgReserveReply, core.ResultReserved)}
	inResDecl    = input{name: "DECLINED(reserve)", msg: reply(core.MsgReserveReply, core.ResultDeclined)}
	inCredited   = input{name: "CREDITED", msg: reply(core.MsgCreditReply, core.ResultCredited)}
	inCredDecl   = input{name: "DECLINED(credit)", msg: reply(core.MsgCreditReply, core.ResultDeclined)}
	inAlready    = input{name: "ALREADY_CREDITED", msg: reply(core.MsgCancelReply, core.ResultAlreadyCredited)}
	inCancelled  = input{name: "CANCELLED", msg: reply(core.MsgCancelReply, core.ResultCancelled)}
	inCommitted  = input{name: "COMMITTED", msg: reply(core.MsgCommitReply, core.ResultCommitted)}
	inVoided     = input{name: "VOIDED", msg: reply(core.MsgVoidReply, core.ResultVoided)}
	inResDL      = input{name: "reserve deadline", timer: core.TimerReserveDeadline}
	inCredDL     = input{name: "credit deadline", timer: core.TimerCreditDeadline}
	inPay        = input{name: "Pay", msg: pay()}
	inStatus     = input{name: "Status", msg: status()}
	columns      = []input{inPay, inStatus, inReserved, inResDecl, inCredited, inCredDecl, inAlready, inCancelled, inCommitted, inVoided, inResDL, inCredDL}
	pathToStates = map[core.SwitchState][]input{
		core.SwitchInitiated:       {inPay},
		core.SwitchDebitReserved:   {inPay, inReserved},
		core.SwitchCreditUncertain: {inPay, inReserved, inCredDL},
		core.SwitchCreditPosted:    {inPay, inReserved, inCredited},
		core.SwitchReversalPending: {inPay, inResDL},
		core.SwitchCompleted:       {inPay, inReserved, inCredited, inCommitted},
		core.SwitchFailed:          {inPay, inResDecl},
		core.SwitchReversed:        {inPay, inResDL, inVoided},
	}
)

// table is docs/PROTOCOL.md §4 as data: state -> input name -> next state.
// Missing entries are ignored inputs. Pay and Status never change state.
var table = map[core.SwitchState]map[string]core.SwitchState{
	core.SwitchInitiated: {
		inReserved.name: core.SwitchDebitReserved, inResDecl.name: core.SwitchFailed, inResDL.name: core.SwitchReversalPending,
	},
	core.SwitchDebitReserved: {
		inCredited.name: core.SwitchCreditPosted, inCredDecl.name: core.SwitchReversalPending, inCredDL.name: core.SwitchCreditUncertain,
	},
	core.SwitchCreditUncertain: {
		inCredited.name: core.SwitchCreditPosted, inCredDecl.name: core.SwitchReversalPending,
		inAlready.name: core.SwitchCreditPosted, inCancelled.name: core.SwitchReversalPending,
	},
	core.SwitchCreditPosted:    {inCommitted.name: core.SwitchCompleted},
	core.SwitchReversalPending: {inVoided.name: core.SwitchReversed},
}

// outbound is the request each non-terminal state keeps outstanding.
var outbound = map[core.SwitchState]struct {
	kind core.MsgKind
	step core.Step
	to   core.NodeID
}{
	core.SwitchInitiated:       {core.MsgDebitReserve, core.StepReserve, remitter},
	core.SwitchDebitReserved:   {core.MsgCredit, core.StepCredit, benef},
	core.SwitchCreditUncertain: {core.MsgCreditCancel, core.StepCancel, benef},
	core.SwitchCreditPosted:    {core.MsgDebitCommit, core.StepCommit, remitter},
	core.SwitchReversalPending: {core.MsgDebitVoid, core.StepVoid, remitter},
}

func (f *fixture) apply(in input) {
	f.t.Helper()
	var err error
	if in.timer != core.TimerNone {
		err = f.s.Fire(core.Timer{Txn: txn, Kind: in.timer})
	} else {
		m := in.msg
		err = f.s.Handle(&m)
	}
	if err != nil {
		f.t.Fatalf("%s: %v", in.name, err)
	}
}

func (f *fixture) state() core.SwitchState {
	st := core.SwitchNone
	f.s.Txns(func(id core.TxnID, s core.SwitchState) {
		if id == txn {
			st = s
		}
	})
	return st
}

func (f *fixture) drive(st core.SwitchState) {
	f.t.Helper()
	for _, in := range pathToStates[st] {
		f.apply(in)
	}
	if got := f.state(); got != st {
		f.t.Fatalf("setup reached %s, want %s", got, st)
	}
	f.rig.Reset()
}

func checkRequest(t testing.TB, m core.Message, st core.SwitchState) {
	t.Helper()
	want := outbound[st]
	if m.Kind != want.kind || m.ID != core.MsgIDFor(txn, want.step) || m.To != want.to || m.From != core.NodeSwitch ||
		m.Txn != txn || m.Amount != amount || m.Payer != payer || m.Payee != payee {
		t.Fatalf("request in %s = %+v", st, m)
	}
}

func TestStateTable(t *testing.T) {
	for _, st := range allStates {
		for _, in := range columns {
			t.Run(st.String()+"/"+in.name, func(t *testing.T) {
				f := newFixture(t)
				f.drive(st)
				f.apply(in)
				next, moves := table[st][in.name]
				if !moves {
					next = st
				}
				if got := f.state(); got != next {
					t.Fatalf("state = %s, want %s", got, next)
				}
				checkStep(t, f, st, next, in)
				f.rig.Reset()
				f.restart()
				if got := f.state(); got != next {
					t.Fatalf("after restart state = %s, want %s", got, next)
				}
				sent := f.rig.Net.Take()
				if next.Terminal() != (len(sent) == 0) {
					t.Fatalf("recover sent %d messages in %s", len(sent), next)
				}
				if len(sent) == 1 {
					checkRequest(t, sent[0], next)
				}
			})
		}
	}
}

func checkStep(t *testing.T, f *fixture, st, next core.SwitchState, in input) {
	t.Helper()
	moves := next != st // the table has no self-loops
	sent, events := f.rig.Net.Take(), f.rig.Obs.Take()
	if in.msg.Kind == core.MsgPay || in.msg.Kind == core.MsgStatus {
		if len(sent) != 1 || sent[0].Kind != core.MsgStatusReply || sent[0].Status != st.Status() ||
			sent[0].ID != in.msg.ID || sent[0].To != core.NodePSP || len(events) != 0 {
			t.Fatalf("status reply = %+v events %+v", sent, events)
		}
		return
	}
	if !moves {
		if len(sent) != 0 {
			t.Fatalf("ignored input sent %+v", sent)
		}
		// A dash cell, a stale deadline included, is an Ignored event.
		if len(events) != 1 || events[0].Kind != core.EvIgnored {
			t.Fatalf("events = %+v", events)
		}
		if in.timer != core.TimerNone && (events[0].Msg != core.MsgNone || events[0].Result != core.Result(in.timer)) {
			t.Fatalf("stale deadline event = %+v", events[0])
		}
		return
	}
	if len(events) != 1 || events[0].Kind != core.EvTransition ||
		events[0].StateFrom != st.Code() || events[0].StateTo != next.Code() {
		t.Fatalf("events = %+v", events)
	}
	if next.Status().Terminal() && !st.Status().Terminal() {
		// The outcome is decided: the notification to the PSP comes first
		// (ADR 0016, ADR 0024).
		if len(sent) == 0 {
			t.Fatalf("deciding transition to %s sent nothing", next)
		}
		checkNotification(t, sent[0], next)
		sent = sent[1:]
	}
	if next.Terminal() {
		if len(sent) != 0 {
			t.Fatalf("terminal transition sent %+v", sent)
		}
		return
	}
	if len(sent) != 1 {
		t.Fatalf("sent %d messages", len(sent))
	}
	checkRequest(t, sent[0], next)
}

func TestFencing(t *testing.T) {
	tests := []struct {
		name string
		st   core.SwitchState
		edit func(m *core.Message)
		msg  core.Message
	}{
		{"wrong msg id", core.SwitchInitiated, func(m *core.Message) { m.ID++ }, inReserved.msg},
		{"retry-style msg id of another step", core.SwitchInitiated,
			func(m *core.Message) { m.ID = core.MsgIDFor(txn, core.StepCredit) }, inReserved.msg},
		{"wrong sender", core.SwitchInitiated, func(m *core.Message) { m.From = benef }, inReserved.msg},
		{"credit from payer bank", core.SwitchDebitReserved, func(m *core.Message) { m.From = remitter }, inCredited.msg},
		{"unknown txn", core.SwitchInitiated, func(m *core.Message) { m.Txn = 99; m.ID = core.MsgIDFor(99, core.StepReserve) }, inReserved.msg},
		{"unexpected result", core.SwitchInitiated, func(m *core.Message) { m.Result = core.ResultCredited }, inReserved.msg},
		{"commit reply with void result", core.SwitchCreditPosted, func(m *core.Message) { m.Result = core.ResultVoided }, inCommitted.msg},
		{"request kind", core.SwitchInitiated, func(m *core.Message) { m.Kind = core.MsgDebitReserve }, inReserved.msg},
		{"pay from client", core.SwitchInitiated, func(m *core.Message) { m.From = core.NodeClient }, inPay.msg},
		{"status from bank", core.SwitchInitiated, func(m *core.Message) { m.From = remitter }, inStatus.msg},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			f.drive(tc.st)
			m := tc.msg
			tc.edit(&m)
			if err := f.s.Handle(&m); err != nil {
				t.Fatal(err)
			}
			events := f.rig.Obs.Take()
			if f.state() != tc.st || len(f.rig.Net.Take()) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored {
				t.Fatalf("not ignored: state %s events %+v", f.state(), events)
			}
		})
	}
}

// deleteCounter counts the deletes of the batches written to Storage.
type deleteCounter struct {
	core.Storage
	deletes int
}

func (d *deleteCounter) Update(b *core.Batch) error {
	for i := range b.Len() {
		if b.Op(i).Kind == core.OpDelete {
			d.deletes++
		}
	}
	return d.Storage.Update(b)
}

func TestPayValidation(t *testing.T) {
	tests := []struct {
		name string
		edit func(m *core.Message)
	}{
		{"zero amount", func(m *core.Message) { m.Amount = 0 }},
		{"negative amount", func(m *core.Message) { m.Amount = -5 }},
		{"amount above max", func(m *core.Message) { m.Amount = core.MaxPaymentAmount + 1 }},
		{"payer bank missing", func(m *core.Message) { m.Payer = core.NewAccountID(core.BankNode(2), 16) }},
		{"payee bank missing", func(m *core.Message) { m.Payee = core.NewAccountID(core.BankNode(2), 16) }},
		{"payer not a bank", func(m *core.Message) { m.Payer = core.NewAccountID(core.NodeSwitch, 16) }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			rec := &deleteCounter{Storage: f.rig.Store.Storage}
			f.rig.Store.Storage = rec
			m := pay()
			tc.edit(&m)
			if err := f.s.Handle(&m); err != nil {
				t.Fatal(err)
			}
			// The reply to Pay carries FAILED, so no notification is
			// sent, and the commit deletes no outbox entry, as none exists.
			sent := f.rig.Net.Take()
			if f.state() != core.SwitchFailed || len(sent) != 1 || sent[0].Kind != core.MsgStatusReply ||
				sent[0].ID != m.ID || sent[0].Status != core.StatusFailed || len(f.rig.Clock.Take()) != 0 {
				t.Fatalf("state %s sent %+v", f.state(), sent)
			}
			if rec.deletes != 0 {
				t.Fatalf("immediate failure staged %d deletes", rec.deletes)
			}
		})
	}
	f := newFixture(t)
	m := pay()
	m.Amount = core.MaxPaymentAmount
	_ = f.s.Handle(&m)
	if f.state() != core.SwitchInitiated {
		t.Fatal("maximum amount must be accepted")
	}
}

func TestStatusUnknown(t *testing.T) {
	f := newFixture(t)
	m := status()
	if err := f.s.Handle(&m); err != nil {
		t.Fatal(err)
	}
	sent := f.rig.Net.Take()
	if len(sent) != 1 || sent[0].Status != core.StatusUnknown || sent[0].ID != m.ID || sent[0].Txn != txn {
		t.Fatalf("reply = %+v", sent)
	}
}

func TestTimersArmed(t *testing.T) {
	f := newFixture(t)
	f.rig.Rand.V = 1 << 62
	f.apply(inPay)
	armed := f.rig.Clock.Take()
	if len(armed) != 2 || armed[0].Timer.Kind != core.TimerReserveDeadline || armed[0].D != cfg.ReserveDeadline ||
		armed[1].Timer.Kind != core.TimerRetry {
		t.Fatalf("armed = %+v", armed)
	}
	f.apply(inReserved)
	armed = f.rig.Clock.Take()
	if len(armed) != 1 || armed[0].Timer.Kind != core.TimerCreditDeadline || armed[0].D != cfg.CreditDeadline {
		t.Fatalf("a retry timer was pending, so only the deadline is armed: %+v", armed)
	}
	f.rig.Net.Take()
	for i := 0; i < 3; i++ {
		if err := f.s.Fire(core.Timer{Txn: txn, Kind: core.TimerRetry}); err != nil {
			t.Fatal(err)
		}
		sent, armed := f.rig.Net.Take(), f.rig.Clock.Take()
		if len(sent) != 1 || len(armed) != 1 || armed[0].Timer.Kind != core.TimerRetry {
			t.Fatalf("retry %d: sent %+v armed %+v", i, sent, armed)
		}
		checkRequest(t, sent[0], core.SwitchDebitReserved)
	}
	f.apply(inCredited)
	f.apply(inCommitted)
	f.rig.Reset()
	if err := f.s.Fire(core.Timer{Txn: txn, Kind: core.TimerRetry}); err != nil {
		t.Fatal(err)
	}
	if len(f.rig.Net.Take()) != 0 || len(f.rig.Clock.Take()) != 0 {
		t.Fatal("retry after terminal must do nothing")
	}
}

func TestRecoverRearms(t *testing.T) {
	f := newFixture(t)
	ids := map[core.SwitchState]core.TxnID{}
	for i, st := range allStates {
		id := core.TxnID(100 + i)
		ids[st] = id
		for _, in := range pathToStates[st] {
			if in.timer != core.TimerNone {
				_ = f.s.Fire(core.Timer{Txn: id, Kind: in.timer})
				continue
			}
			m := in.msg
			m.Txn = id
			m.ID = core.MsgIDFor(id, m.ID.Step())
			_ = f.s.Handle(&m)
		}
	}
	f.rig.Reset()
	f.restart()
	sent, armed := f.rig.Net.Take(), f.rig.Clock.Take()
	retries := map[core.TxnID]int{}
	deadlines := map[core.TxnID]core.TimerKind{}
	for _, a := range armed {
		if a.Timer.Kind == core.TimerRetry {
			retries[a.Timer.Txn]++
		} else {
			deadlines[a.Timer.Txn] = a.Timer.Kind
		}
	}
	resent := map[core.TxnID]core.MsgKind{}
	for _, m := range sent {
		resent[m.Txn] = m.Kind
	}
	for st, id := range ids {
		if st.Terminal() {
			if retries[id] != 0 || resent[id] != core.MsgNone {
				t.Fatalf("%s: terminal txn re-armed or re-sent", st)
			}
			continue
		}
		if retries[id] != 1 || resent[id] != outbound[st].kind {
			t.Fatalf("%s: retries %d resent %s", st, retries[id], resent[id])
		}
	}
	if deadlines[ids[core.SwitchInitiated]] != core.TimerReserveDeadline ||
		deadlines[ids[core.SwitchDebitReserved]] != core.TimerCreditDeadline || len(deadlines) != 2 {
		t.Fatalf("deadlines = %+v", deadlines)
	}
	if len(sent) != 5 {
		t.Fatalf("recover sent %d messages, want one per non-terminal txn", len(sent))
	}
}

func TestUpdateFailureSendsNothing(t *testing.T) {
	for _, mode := range []coretest.CrashMode{coretest.CrashBeforeApply, coretest.CrashAfterApply} {
		f := newFixture(t)
		f.drive(core.SwitchInitiated)
		f.rig.Store.CrashNext(mode)
		m := inReserved.msg
		if err := f.s.Handle(&m); !errors.Is(err, core.ErrCrashed) {
			t.Fatalf("err = %v", err)
		}
		// The transition event is observed exactly when the batch is
		// durable; messages and timers never follow a failed Update.
		wantEvents := 0
		if mode == coretest.CrashAfterApply {
			wantEvents = 1
		}
		if n, ev, tm := len(f.rig.Net.Take()), len(f.rig.Obs.Take()), len(f.rig.Clock.Take()); n != 0 || ev != wantEvents || tm != 0 {
			t.Fatalf("failed commit: %d messages, %d events, %d timers; want 0, %d, 0", n, ev, tm, wantEvents)
		}
		f.restart()
		want := core.SwitchInitiated
		if mode == coretest.CrashAfterApply {
			want = core.SwitchDebitReserved
		}
		if f.state() != want {
			t.Fatalf("mode %d: state after restart %s", mode, f.state())
		}
		sent := f.rig.Net.Take()
		if len(sent) != 1 {
			t.Fatalf("recover sent %+v", sent)
		}
		checkRequest(t, sent[0], want)
	}
}

func TestAuthFailureIgnored(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.Auth = coretest.DenyAuth{}
	f.restart()
	m := pay()
	if err := f.s.Handle(&m); err != nil {
		t.Fatal(err)
	}
	events := f.rig.Obs.Take()
	if f.state() != core.SwitchNone || len(f.rig.Net.Take()) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored {
		t.Fatalf("events %+v", events)
	}
}

func TestBackoff(t *testing.T) {
	b := core.Backoff{Base: 50, Cap: 1000}
	hi := &coretest.Rand{V: ^uint64(0)}
	zero := &coretest.Rand{}
	for n, want := range map[uint32]core.Duration{0: 50, 1: 100, 2: 200, 3: 400, 4: 800, 5: 1000, 63: 1000, 200: 1000} {
		// With V = 2^64-1 the draw is 2^64-1 mod (ceiling+1); check the bound instead.
		if got := b.Delay(n, hi); got > want || got < 25 {
			t.Fatalf("attempt %d: %d outside [25, %d]", n, got, want)
		}
		if got := b.Delay(n, zero); got != 25 {
			t.Fatalf("attempt %d with zero draw: %d, want floor 25", n, got)
		}
	}
	rapid.Check(t, func(t *rapid.T) {
		base := core.Duration(rapid.Int64Range(1, 1<<40).Draw(t, "base"))
		capD := core.Duration(rapid.Int64Range(int64(base), 1<<50).Draw(t, "cap"))
		n := rapid.Uint32().Draw(t, "n")
		r := &coretest.Rand{V: rapid.Uint64().Draw(t, "r")}
		d := core.Backoff{Base: base, Cap: capD}.Delay(n, r)
		ceiling := capD
		if n < 62 && base<<n <= capD && base<<n > 0 {
			ceiling = base << n
		}
		if d < base/2 || d > ceiling {
			t.Fatalf("delay %d outside [%d, %d]", d, base/2, ceiling)
		}
	})
}

func TestStatusReplyDoesNotAllocate(t *testing.T) {
	f := newFixture(t)
	f.apply(inPay)
	f.rig.Env.Net = discard{}
	f.rig.Env.Observer = discard{}
	f.rig.Env.Clock = discard{}
	f.restart()
	m := status()
	allocs := testing.AllocsPerRun(100, func() { _ = f.s.Handle(&m) })
	if allocs != 0 {
		t.Fatalf("Status allocates %.1f times", allocs)
	}
	retry := core.Timer{Txn: txn, Kind: core.TimerRetry}
	allocs = testing.AllocsPerRun(100, func() { _ = f.s.Fire(retry) })
	if allocs != 0 {
		t.Fatalf("retry allocates %.1f times", allocs)
	}
}

type discard struct{}

func (discard) Send(*core.Message)            {}
func (discard) Observe(*core.Event)           {}
func (discard) Now() core.Time                { return 0 }
func (discard) Arm(core.Duration, core.Timer) {}

// TestRandomInputsFollowTheTable feeds random replies, duplicates, and timers
// and checks that every observed transition is an edge of the state table,
// that terminal states are never left, and that the outbox holds an entry
// exactly for non-terminal transactions.
func TestRandomInputsFollowTheTable(t *testing.T) {
	rapid.Check(t, func(rt *rapid.T) {
		f := newFixture(t)
		f.apply(inPay)
		f.rig.Reset()
		steps := rapid.IntRange(1, 40).Draw(rt, "steps")
		for i := 0; i < steps; i++ {
			in := rapid.SampledFrom(columns).Draw(rt, "input")
			if rapid.IntRange(0, 9).Draw(rt, "restart") == 0 {
				f.restart()
			}
			if rapid.Bool().Draw(rt, "retry") {
				_ = f.s.Fire(core.Timer{Txn: txn, Kind: core.TimerRetry})
			}
			f.apply(in)
			for _, e := range f.rig.Obs.Take() {
				if e.Kind != core.EvTransition {
					continue
				}
				from, to := core.SwitchState(e.StateFrom), core.SwitchState(e.StateTo)
				if table[from][in.name] != to {
					rt.Fatalf("transition %s -> %s on %s is not in the table", from, to, in.name)
				}
			}
			checkOutbox(rt, f)
		}
	})
}

func checkOutbox(t *rapid.T, f *fixture) {
	var state core.SwitchState
	outbox := false
	_ = f.rig.Store.Load(func(k core.Key, v []byte) error {
		if k.Space == core.SpaceTxn {
			state = core.SwitchState(v[1])
		}
		if k.Space == core.SpaceOutbox {
			outbox = true
		}
		return nil
	})
	if state != f.state() || outbox == state.Terminal() {
		t.Fatalf("stored state %s (memory %s), outbox %v", state, f.state(), outbox)
	}
}
