package api_test

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

const (
	recoveryTenant  core.TenantID = 0x7e57
	recoveryOpening core.Paise    = 10_000_00
	recoveryAmount  core.Paise    = 123_00
	// entriesPerAccount is more than any account of these tests has.
	entriesPerAccount = 1000
	// storeTimeout bounds each read-model statement of these tests, with
	// room for a database that other test packages load at the same time.
	storeTimeout = 5 * time.Second
)

// recoveryAccounts are customer accounts on every bank; payments go from
// the first to the others.
var recoveryAccounts = []core.AccountID{
	core.NewAccountID(core.BankNode(0), 1001),
	core.NewAccountID(core.BankNode(1), 1002),
	core.NewAccountID(core.BankNode(2), 1003),
	core.NewAccountID(core.BankNode(0), 1004),
}

// recoveryPayments covers every posting step: a completed payment within
// one bank and across banks (reserve, credit, commit), a reversed one
// (reserve, void), and a failed one (no posting).
var recoveryPayments = []struct {
	payee    core.AccountID
	scenario runtime.Scenario
	amount   core.Paise
}{
	{recoveryAccounts[1], runtime.ScenarioNone, recoveryAmount},
	{recoveryAccounts[3], runtime.ScenarioNone, recoveryAmount},
	{recoveryAccounts[2], runtime.ScenarioBeneficiaryDeclines, recoveryAmount},
	{recoveryAccounts[1], runtime.ScenarioNone, recoveryOpening * 2},
	{recoveryAccounts[2], runtime.ScenarioCreditResultLost, recoveryAmount},
}

// lossySink passes observations on to the read model's projector, except
// every second posting and every switch transition into a terminal state,
// which it drops as if they had been queued when the process stopped or
// came from a commit whose outcome was unknown. A failed or reversed
// payment so loses its outcome; a completed one keeps the outcome decided
// at CREDIT_POSTED and loses only its COMPLETED transition, which the
// repair must add too.
type lossySink struct {
	next     runtime.Sink
	postings atomic.Int64
	dropped  atomic.Int64
}

func (s *lossySink) Record(o *runtime.Observation) {
	e := &o.Event
	lose := e.Kind == core.EvPosting && s.postings.Add(1)%2 == 0 ||
		e.Kind == core.EvTransition && e.Node == core.NodeSwitch && core.SwitchState(e.StateTo).Terminal()
	if lose {
		s.dropped.Add(1)
		return
	}
	s.next.Record(o)
}

// readModel is a projector over repo, running until the test ends, and the
// reconciler that repairs repo on every recovery.
type readModel struct {
	proj *api.Projector
	hook *api.Reconciler
}

func newReadModel(t *testing.T, repo repotest.Repo) readModel {
	t.Helper()
	proj := api.NewProjector(repo, nil, storeTimeout)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { proj.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	now := func() time.Time { return runtimetest.Start }
	return readModel{proj: proj, hook: api.NewReconciler(repo, proj, now, storeTimeout)}
}

// openRecoverySandbox waits until every actor has recovered, which may
// take a retry, records the sandbox and its accounts, as the API does
// before any bank opens one, and opens them.
func openRecoverySandbox(t *testing.T, repo repotest.Repo, d *runtimetest.Deployment) {
	t.Helper()
	d.AwaitReady(t)
	sb := api.Sandbox{ID: recoveryTenant, CreatedAt: runtimetest.Start, ExpiresAt: runtimetest.Start.Add(time.Hour)}
	var accts []api.Account
	for _, a := range recoveryAccounts {
		accts = append(accts, api.Account{ID: a, Sandbox: sb.ID, Label: "a", Opening: recoveryOpening})
	}
	if err := repo.CreateSandbox(context.Background(), sb, api.KeyRecord{ID: "recovery", Sandbox: sb.ID}, accts); err != nil {
		t.Fatal(err)
	}
	for _, a := range recoveryAccounts {
		d.OpenAccount(t, a, recoveryOpening, recoveryTenant)
	}
}

// pay makes payment i of recoveryPayments, records it as the API does,
// and returns its TxnID once the switch knows it.
func pay(t *testing.T, repo repotest.Repo, d *runtimetest.Deployment, i int) core.TxnID {
	t.Helper()
	p := recoveryPayments[i]
	key := core.IdemKey(i + 1)
	if err := d.Scenarios.Expect(key, core.Fingerprint(key), p.scenario); err != nil {
		t.Fatal(err)
	}
	payer := recoveryAccounts[0]
	txn := d.Pay(t, core.Message{Key: key, Fingerprint: core.Fingerprint(key), Payer: payer, Payee: p.payee,
		Amount: p.amount, Tenant: recoveryTenant})
	err := repotest.CreatePayment(context.Background(), repo, api.Payment{ID: txn, Sandbox: recoveryTenant, Payer: payer,
		Payee: p.payee, Amount: p.amount, Scenario: p.scenario, CreatedAt: runtimetest.Start})
	if err != nil {
		t.Fatal(err)
	}
	return txn
}

// settleAll makes every payment of recoveryPayments, drives each to its
// outcome, and returns the outcomes the switch reached.
func settleAll(t *testing.T, repo repotest.Repo, d *runtimetest.Deployment) map[core.TxnID]core.PaymentStatus {
	t.Helper()
	want := map[core.TxnID]core.PaymentStatus{}
	for i := range recoveryPayments {
		txn := pay(t, repo, d, i)
		tr := d.Settle(t, txn)
		want[txn] = tr.Status()
	}
	return want
}

// TestReadModelRepairedAfterRestart is the crash test on memrepo and
// memstore; TestReadModelRepairedAfterRestartOnPostgreSQL runs it on
// pgrepo and pgstore.
func TestReadModelRepairedAfterRestart(t *testing.T) {
	checkReadModelRepairedAfterRestart(t, memrepo.New(), runtimetest.MemStores())
}

// checkReadModelRepairedAfterRestart runs payments while the read model
// loses observations, stops every actor as the end of the process would,
// and starts them again on the same storage: once they have recovered,
// the read model matches the journal for every account and payment.
func checkReadModelRepairedAfterRestart(t *testing.T, repo repotest.Repo, stores runtime.StoreFor) {
	first := newReadModel(t, repo)
	lossy := &lossySink{next: first.proj}
	d := runtimetest.DeployWithHook(t, runtimetest.RealRoles(), lossy, stores, first.hook)
	openRecoverySandbox(t, repo, d)
	want := settleAll(t, repo, d)
	d.Stop()
	if err := first.proj.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if lossy.dropped.Load() == 0 || matchesJournal(t, repo, stores, want) == "" {
		t.Fatal("the read model lost nothing before the restart, so the test proves nothing")
	}

	second := newReadModel(t, repo)
	restarted := runtimetest.DeployWithHook(t, runtimetest.RealRoles(), second.proj, stores, second.hook)
	restarted.AwaitReady(t)
	if diff := matchesJournal(t, repo, stores, want); diff != "" {
		t.Fatalf("after the restart: %s", diff)
	}
}

// durableThenFail is an actor's storage whose next Update, once armed,
// becomes durable and then reports failure, as a commit whose connection
// dropped after the database committed it: the runtime rebuilds the actor
// and never publishes the commit's events (ADR 0013).
type durableThenFail struct {
	core.Storage
	armed *atomic.Bool
}

func (s durableThenFail) Update(b *core.Batch) error {
	if err := s.Storage.Update(b); err != nil {
		return err
	}
	if s.armed.CompareAndSwap(true, false) {
		return errCrash
	}
	return nil
}

func TestReadModelRepairedAfterUnknownOutcome(t *testing.T) {
	checkReadModelRepairedAfterUnknownOutcome(t, memrepo.New(), runtimetest.MemStores())
}

// checkReadModelRepairedAfterUnknownOutcome commits the payer bank's
// reserve of every payment durably but reports each commit as failed. The
// runtime rebuilds the bank, which re-answers the switch's retry from its
// inbox, so the payments settle; the reserve postings were never observed,
// and without a restart the read model still matches the journal.
func checkReadModelRepairedAfterUnknownOutcome(t *testing.T, repo repotest.Repo, mem runtime.StoreFor) {
	var armed atomic.Bool
	stores := func(n core.NodeID) (core.Storage, error) {
		s, err := mem(n)
		if err != nil || n != recoveryAccounts[0].Bank() {
			return s, err
		}
		return durableThenFail{Storage: s, armed: &armed}, nil
	}
	rm := newReadModel(t, repo)
	d := runtimetest.DeployWithHook(t, runtimetest.RealRoles(), rm.proj, stores, rm.hook)
	openRecoverySandbox(t, repo, d)
	want := map[core.TxnID]core.PaymentStatus{}
	for i := range recoveryPayments {
		armed.Store(true)
		txn := pay(t, repo, d, i)
		tr := d.Settle(t, txn)
		want[txn] = tr.Status()
		if armed.Load() {
			t.Fatalf("payment %d: the payer's bank never committed", i)
		}
	}
	if err := rm.proj.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if diff := matchesJournal(t, repo, mem, want); diff != "" {
		t.Fatalf("after the unknown outcomes: %s", diff)
	}
}

// accountLedger is what the banks' journals give one customer account: its
// balances and, per transaction and step, the entry's amount.
type accountLedger struct {
	balance api.Balance
	entries map[entryKey]core.Paise
}

type entryKey struct {
	txn  core.TxnID
	step api.Step
}

// journalLedgers reads every bank's journal and computes, independently of
// the Projector, what the read model must show for each customer account.
func journalLedgers(t *testing.T, stores runtime.StoreFor) map[core.AccountID]*accountLedger {
	t.Helper()
	out := map[core.AccountID]*accountLedger{}
	payers := map[core.TxnID]core.AccountID{}
	post := func(a core.AccountID, txn core.TxnID, step api.Step, avail, held core.Paise) {
		l := out[a]
		if l == nil {
			l = &accountLedger{entries: map[entryKey]core.Paise{}}
			out[a] = l
		}
		l.balance.Available += avail
		l.balance.Held += held
		l.entries[entryKey{txn, step}] = avail
	}
	for i := range runtimetest.Banks {
		s, err := stores(core.BankNode(i))
		if err != nil {
			t.Fatal(err)
		}
		err = s.Journal(func(_ uint64, rec []byte) error {
			var r ledger.Record
			if err := ledger.DecodeRecord(rec, &r); err != nil {
				return err
			}
			p := &r.Posting
			//exhaustive:ignore
			switch p.Kind {
			case core.MsgOpenAccount:
				post(p.To, p.Txn, api.StepOpening, p.Amount, 0)
			case core.MsgCredit:
				post(p.To, p.Txn, api.StepCredit, p.Amount, 0)
			case core.MsgDebitReserve:
				payers[p.Txn] = p.From
				post(p.From, p.Txn, api.StepReserve, -p.Amount, p.Amount)
			case core.MsgDebitVoid:
				post(p.To, p.Txn, api.StepVoid, p.Amount, -p.Amount)
			case core.MsgDebitCommit:
				post(payers[p.Txn], p.Txn, api.StepCommit, 0, -p.Amount)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	return out
}

// matchesJournal compares the read model with the journals and with the
// outcomes the switch reached, and describes the first difference, or
// returns "" if there is none.
func matchesJournal(t *testing.T, repo repotest.Repo, stores runtime.StoreFor, outcomes map[core.TxnID]core.PaymentStatus) string {
	t.Helper()
	ctx := context.Background()
	journal := journalLedgers(t, stores)
	for _, a := range recoveryAccounts {
		want := journal[a]
		got, err := repotest.Balance(ctx, repo, a)
		if err != nil {
			t.Fatal(err)
		}
		if got != want.balance {
			return fmt.Sprintf("account %x: balance %+v, journal %+v", uint64(a), got, want.balance)
		}
		entries, err := repotest.Entries(ctx, repo, a, 0, entriesPerAccount)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != len(want.entries) {
			return fmt.Sprintf("account %x: %d entries, journal %d", uint64(a), len(entries), len(want.entries))
		}
		for _, e := range entries {
			if amt, ok := want.entries[entryKey{e.Txn, e.Step}]; !ok || amt != e.Amount {
				return fmt.Sprintf("account %x: entry %+v not in the journal", uint64(a), e)
			}
		}
	}
	for txn, status := range outcomes {
		p, err := repo.Payment(ctx, txn)
		if err != nil {
			t.Fatal(err)
		}
		// Settle waited for the switch's terminal state, so the trail ends
		// there, not at CREDIT_POSTED.
		n := len(p.Transitions)
		if p.Status != status || n == 0 || !p.Transitions[n-1].State.Terminal() ||
			p.Transitions[n-1].State.Status() != status {
			return fmt.Sprintf("payment %x: status %s with %d transitions, switch %s", uint64(txn), p.Status, n, status)
		}
	}
	return ""
}
