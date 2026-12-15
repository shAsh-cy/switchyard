package runtime

import (
	"errors"
	"sync"
	"sync/atomic"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Scenario is a sandbox scenario payee: a way to make a payment take a
// specific protocol path on purpose (api/openapi.yaml, Scenario).
type Scenario uint8

// Scenarios.
const (
	// ScenarioNone is a normal payment.
	ScenarioNone Scenario = iota
	// ScenarioBeneficiaryDeclines rewrites the Credit's payee to an account
	// that does not exist, so the beneficiary bank declines and the payment
	// ends REVERSED.
	ScenarioBeneficiaryDeclines
	// ScenarioCreditTimeout holds the Credit until the switch's credit
	// deadline has sent CreditCancel, delivers the cancel first, and only
	// then the held Credit. The payment ends REVERSED through cancel.
	ScenarioCreditTimeout
	// ScenarioCreditResultLost drops every CreditReply, so the credit is
	// applied but the switch never hears of it until CreditCancel returns
	// ALREADY_CREDITED. The payment ends COMPLETED.
	ScenarioCreditResultLost
	scenarioCount
)

var scenarioNames = [scenarioCount]string{
	ScenarioNone:                "none",
	ScenarioBeneficiaryDeclines: "beneficiary_declines",
	ScenarioCreditTimeout:       "credit_timeout",
	ScenarioCreditResultLost:    "credit_result_lost",
}

// String returns the API name of s.
func (s Scenario) String() string {
	if s < scenarioCount {
		return scenarioNames[s]
	}
	return "unknown"
}

// ParseScenario parses an API scenario name.
func ParseScenario(name string) (Scenario, bool) {
	for i, n := range scenarioNames {
		if n == name {
			return Scenario(i), true
		}
	}
	return ScenarioNone, false
}

// ErrScenarioCapacity reports that too many scenario payments are pending.
var ErrScenarioCapacity = errors.New("runtime: too many pending scenario payments")

// UnknownPayee returns an account of bank that is never opened: the last
// reserved number below the first customer account.
func UnknownPayee(bank core.NodeID) core.AccountID {
	return core.NewAccountID(bank, core.FirstCustomerAccount-1)
}

// Scenarios is the transport Interceptor that implements scenario payees.
// The API registers the scenario of a client request by its idempotency key
// and fingerprint before submitting it; the PSP copies both into Pay, which
// binds the scenario to the transaction. Protocol code never sees the
// scenario.
//
// The fingerprint is part of the registration because requests with one
// key may run at the same time (ADR 0019): only the request whose body the
// PSP's record holds can bind its scenario, so a concurrent request with
// another body cannot give the payment its scenario.
type Scenarios struct {
	mu sync.Mutex
	// tracked is len(byKey)+len(byTxn), stored under mu after every change,
	// so that Intercept passes every message through without taking mu
	// while no scenario payment is tracked: the common case.
	tracked atomic.Int64
	limit   int
	byKey   map[request]pending
	byTxn   map[core.TxnID]Scenario
	held    map[core.TxnID]core.Message
}

// request identifies a client request: its idempotency key and fingerprint.
type request struct {
	key core.IdemKey
	fp  core.Fingerprint
}

// pending is a registered scenario and the number of requests that
// registered it and have not forgotten it.
type pending struct {
	sc    Scenario
	count int
}

// NewScenarios returns an interceptor that tracks at most limit scenario
// payments, counting requests not yet bound to a transaction and bound
// transactions not yet settled together.
func NewScenarios(limit int) *Scenarios {
	return &Scenarios{limit: limit, byKey: map[request]pending{},
		byTxn: map[core.TxnID]Scenario{}, held: map[core.TxnID]core.Message{}}
}

// Expect registers the scenario of the client request with key and
// fingerprint fp. A normal payment needs no registration. Every Expect
// is matched by a Forget once the request knows its transaction or gives
// up; requests with the same key and fingerprint share the registration.
func (s *Scenarios) Expect(key core.IdemKey, fp core.Fingerprint, sc Scenario) error {
	if sc == ScenarioNone {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.recount()
	r := request{key, fp}
	p, ok := s.byKey[r]
	// Pending requests and bound transactions share the limit, so a
	// registered request can always be bound when its Pay passes.
	if !ok && len(s.byKey)+len(s.byTxn) >= s.limit {
		return ErrScenarioCapacity
	}
	s.byKey[r] = pending{sc: sc, count: p.count + 1}
	return nil
}

// Forget drops one request's registration for key and fp; the scenario
// stays registered while another request with them still waits. A
// registration already bound to its transaction is gone, and Forget does
// nothing.
func (s *Scenarios) Forget(key core.IdemKey, fp core.Fingerprint) {
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.recount()
	r := request{key, fp}
	p, ok := s.byKey[r]
	if !ok {
		return
	}
	if p.count <= 1 {
		delete(s.byKey, r)
		return
	}
	p.count--
	s.byKey[r] = p
}

// Restore binds sc to txn directly, for payments still in flight when the
// process restarted. Beyond the limit the payment runs without its
// scenario; the caller restores at most the limit.
func (s *Scenarios) Restore(txn core.TxnID, sc Scenario) {
	if sc == ScenarioNone {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.recount()
	if len(s.byTxn) < s.limit {
		s.byTxn[txn] = sc
	}
}

// recount stores the number of tracked payments in s.tracked. The caller
// holds s.mu.
func (s *Scenarios) recount() { s.tracked.Store(int64(len(s.byKey) + len(s.byTxn))) }

// Intercept implements Interceptor. With nothing tracked it passes m
// through without locking: a request registers its scenario (Expect)
// before it submits the client request that leads to its Pay.
func (s *Scenarios) Intercept(m core.Message, out []core.Message) []core.Message {
	if s.tracked.Load() == 0 {
		return append(out, m)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defer s.recount()
	if m.Kind == core.MsgPay {
		s.bind(&m)
		return append(out, m)
	}
	sc, ok := s.byTxn[m.Txn]
	if !ok {
		return append(out, m)
	}
	if settles(&m) {
		// The payment has reached its outcome: the scenario has nothing
		// left to do.
		delete(s.byTxn, m.Txn)
		delete(s.held, m.Txn)
		return append(out, m)
	}
	switch sc {
	case ScenarioBeneficiaryDeclines:
		if m.Kind == core.MsgCredit {
			m.Payee = UnknownPayee(m.Payee.Bank())
		}
	case ScenarioCreditTimeout:
		return s.holdCredit(m, out)
	case ScenarioCreditResultLost:
		if m.Kind == core.MsgCreditReply {
			return out
		}
	case ScenarioNone, scenarioCount:
	}
	return append(out, m)
}

// settles reports whether m ends the payment's protocol path, after which
// no message of the transaction needs a scenario: the remitter's commit or
// void, a declined reserve (the payment fails without a void), or a
// terminal status from the switch, which also covers a payment that fails
// without contacting any bank. The PSP polls until it sees a terminal
// status, so every payment's entry is removed.
func settles(m *core.Message) bool {
	return m.Kind == core.MsgCommitReply || m.Kind == core.MsgVoidReply ||
		(m.Kind == core.MsgReserveReply && m.Result == core.ResultDeclined) ||
		(m.Kind == core.MsgStatusReply && m.Status.Terminal())
}

// bind moves the scenario registered for the Pay's key and fingerprint to
// its transaction. Expect reserved room for it.
func (s *Scenarios) bind(m *core.Message) {
	r := request{m.Key, m.Fingerprint}
	p, ok := s.byKey[r]
	if !ok {
		return
	}
	delete(s.byKey, r)
	s.byTxn[m.Txn] = p.sc
}

// Pending returns the number of scenario payments tracked.
func (s *Scenarios) Pending() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.byKey) + len(s.byTxn)
}

// holdCredit keeps the latest copy of the Credit (retries are identical)
// until CreditCancel passes, then delivers the cancel followed by the held
// Credit, which the bank refuses because the cancel left a tombstone.
func (s *Scenarios) holdCredit(m core.Message, out []core.Message) []core.Message {
	if m.Kind == core.MsgCredit {
		s.held[m.Txn] = m
		return out
	}
	out = append(out, m)
	if h, ok := s.held[m.Txn]; ok && m.Kind == core.MsgCreditCancel {
		delete(s.held, m.Txn)
		out = append(out, h)
	}
	return out
}
