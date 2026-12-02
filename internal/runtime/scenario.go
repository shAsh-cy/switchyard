package runtime

import (
	"errors"
	"sync"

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
// before submitting it; the PSP copies that key into Pay, which binds the
// scenario to the transaction. Protocol code never sees the scenario.
type Scenarios struct {
	mu    sync.Mutex
	limit int
	byKey map[core.IdemKey]Scenario
	byTxn map[core.TxnID]Scenario
	held  map[core.TxnID]core.Message
}

// NewScenarios returns an interceptor that tracks at most limit pending
// scenario requests and transactions each.
func NewScenarios(limit int) *Scenarios {
	return &Scenarios{limit: limit, byKey: map[core.IdemKey]Scenario{},
		byTxn: map[core.TxnID]Scenario{}, held: map[core.TxnID]core.Message{}}
}

// Expect registers the scenario of the client request with key. A normal
// payment needs no registration.
func (s *Scenarios) Expect(key core.IdemKey, sc Scenario) error {
	if sc == ScenarioNone {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.byKey[key]; !ok && len(s.byKey) >= s.limit {
		return ErrScenarioCapacity
	}
	s.byKey[key] = sc
	return nil
}

// Forget drops the registration of key, for a request that was never
// submitted.
func (s *Scenarios) Forget(key core.IdemKey) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.byKey, key)
}

// Restore binds sc to txn directly, for payments still in flight when the
// process restarted.
func (s *Scenarios) Restore(txn core.TxnID, sc Scenario) {
	if sc == ScenarioNone {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.byTxn) < s.limit {
		s.byTxn[txn] = sc
	}
}

// Intercept implements Interceptor.
func (s *Scenarios) Intercept(m core.Message, out []core.Message) []core.Message {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m.Kind == core.MsgPay {
		s.bind(&m)
		return append(out, m)
	}
	sc, ok := s.byTxn[m.Txn]
	if !ok {
		return append(out, m)
	}
	if m.Kind == core.MsgCommitReply || m.Kind == core.MsgVoidReply {
		// The remitter has settled: the scenario has nothing left to do.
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

func (s *Scenarios) bind(m *core.Message) {
	sc, ok := s.byKey[m.Key]
	if !ok {
		return
	}
	delete(s.byKey, m.Key)
	if len(s.byTxn) < s.limit {
		s.byTxn[m.Txn] = sc
	}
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
