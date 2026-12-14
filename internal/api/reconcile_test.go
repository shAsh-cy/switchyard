package api_test

import (
	"context"
	"errors"
	"slices"
	"sync"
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

var errModel = errors.New("read model unavailable")

// journalStore is a bank's storage that holds only a journal.
type journalStore struct{ records [][]byte }

func (journalStore) Update(*core.Batch) error                { return nil }
func (journalStore) Load(func(core.Key, []byte) error) error { return nil }
func (journalStore) Prune() error                            { return nil }
func (s journalStore) Journal(visit func(uint64, []byte) error) error {
	for i, r := range s.records {
		if err := visit(uint64(i+1), r); err != nil {
			return err
		}
	}
	return nil
}

func journalOf(postings ...ledger.Posting) journalStore {
	var s journalStore
	for i := range postings {
		s.records = append(s.records, ledger.AppendRecord(nil, &ledger.Record{Seq: uint64(i + 1), Posting: postings[i]}))
	}
	return s
}

// faultyModel is a memrepo whose repair methods fail when told to.
type faultyModel struct {
	*memrepo.Repo
	fail string
}

func (m faultyModel) failing(op string) error {
	if m.fail == op {
		return errModel
	}
	return nil
}

func (m faultyModel) Apply(ctx context.Context, changes []api.Change) error {
	if err := m.failing("apply"); err != nil {
		return err
	}
	return m.Repo.Apply(ctx, changes)
}

func (m faultyModel) JournalMark(ctx context.Context, bank core.NodeID) (uint64, error) {
	if err := m.failing("mark"); err != nil {
		return 0, err
	}
	return m.Repo.JournalMark(ctx, bank)
}

func (m faultyModel) KnownAccounts(ctx context.Context, ids []core.AccountID) ([]core.AccountID, error) {
	if err := m.failing("known"); err != nil {
		return nil, err
	}
	return m.Repo.KnownAccounts(ctx, ids)
}

func (m faultyModel) UnsettledPayments(ctx context.Context) (map[core.TxnID]api.Unsettled, error) {
	if err := m.failing("unsettled"); err != nil {
		return nil, err
	}
	return m.Repo.UnsettledPayments(ctx)
}

// syncer is a Projection that has applied everything, or fails.
type syncer struct{ err error }

func (s syncer) Sync(context.Context) error { return s.err }

// switchView is a switch actor that only shows its transactions' states.
type switchView struct {
	core.Actor
	states map[core.TxnID]core.SwitchState
}

func (v switchView) Txns(visit func(core.TxnID, core.SwitchState)) {
	for txn, st := range v.states {
		visit(txn, st)
	}
}

const (
	repairTxn    core.TxnID = 41
	strangerTxn  core.TxnID = 42
	repairAmount core.Paise = 250
)

var (
	repairBank   = core.BankNode(0)
	repairPayer  = core.NewAccountID(repairBank, 107)
	repairPayee  = core.NewAccountID(repairBank, 108)
	expiredAcct  = core.NewAccountID(repairBank, 109)
	repairHolds  = core.NewAccountID(repairBank, core.AcctHolds)
	repairFund   = core.NewAccountID(repairBank, core.AcctFunding)
	repairRecv   = core.NewAccountID(repairBank, core.AcctReceivable)
	repairPayabl = core.NewAccountID(repairBank, core.AcctPayable)
)

// repairJournal opens the payer, pays the payee, credits an account the
// read model does not know, and commits a debit whose reserve and payment
// are unknown.
var repairJournal = journalOf(
	ledger.Posting{From: repairFund, To: repairPayer, Amount: recoveryOpening, Kind: core.MsgOpenAccount},
	ledger.Posting{Txn: repairTxn, From: repairPayer, To: repairHolds, Amount: repairAmount, Kind: core.MsgDebitReserve},
	ledger.Posting{Txn: repairTxn, From: repairRecv, To: repairPayee, Amount: repairAmount, Kind: core.MsgCredit},
	ledger.Posting{Txn: repairTxn, From: repairHolds, To: repairPayabl, Amount: repairAmount, Kind: core.MsgDebitCommit},
	ledger.Posting{Txn: strangerTxn, From: repairRecv, To: expiredAcct, Amount: repairAmount, Kind: core.MsgCredit},
	ledger.Posting{Txn: strangerTxn, From: repairHolds, To: repairPayabl, Amount: repairAmount, Kind: core.MsgDebitCommit},
)

func repairModel(t *testing.T) *memrepo.Repo {
	t.Helper()
	repo := memrepo.New()
	sb := api.Sandbox{ID: recoveryTenant, ExpiresAt: time.Now().Add(time.Hour)}
	accts := []api.Account{{ID: repairPayer, Sandbox: sb.ID}, {ID: repairPayee, Sandbox: sb.ID}}
	if err := repo.CreateSandbox(context.Background(), sb, api.KeyRecord{ID: "repair", Sandbox: sb.ID}, accts); err != nil {
		t.Fatal(err)
	}
	return repo
}

func newReconciler(model api.RepairModel, proj api.Projection) *api.Reconciler {
	return api.NewReconciler(model, proj, func() time.Time { return time.Unix(0, 0) }, time.Second)
}

func TestReconcilerReplaysJournalOnce(t *testing.T) {
	ctx := context.Background()
	repo := repairModel(t)
	r := newReconciler(repo, syncer{})
	for range 2 {
		if err := r.Recovered(ctx, repairBank, repairJournal, nil); err != nil {
			t.Fatal(err)
		}
	}
	if b, _ := repo.Balance(ctx, repairPayer); b != (api.Balance{Available: recoveryOpening - repairAmount}) {
		t.Fatalf("payer = %+v", b)
	}
	if b, _ := repo.Balance(ctx, repairPayee); b != (api.Balance{Available: repairAmount}) {
		t.Fatalf("payee = %+v", b)
	}
	if es, _ := repo.Entries(ctx, expiredAcct, 0, entriesPerAccount); len(es) != 0 {
		t.Fatalf("entries of an unknown account = %+v", es)
	}
	if m, _ := repo.JournalMark(ctx, repairBank); m != uint64(len(repairJournal.records)) {
		t.Fatalf("mark = %d", m)
	}
}

func TestReconcilerRepairsUnsettledPayments(t *testing.T) {
	ctx := context.Background()
	repo := repairModel(t)
	settled, moving, idle := repairTxn, strangerTxn, strangerTxn+1
	for _, txn := range []core.TxnID{settled, moving, idle} {
		if err := repo.CreatePayment(ctx, api.Payment{ID: txn, Sandbox: recoveryTenant, Payer: repairPayer}); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.Apply(ctx, []api.Change{api.TransitionChange(idle, runtime.Transition{State: core.SwitchInitiated})}); err != nil {
		t.Fatal(err)
	}
	view := switchView{states: map[core.TxnID]core.SwitchState{
		settled: core.SwitchCompleted, moving: core.SwitchDebitReserved, idle: core.SwitchInitiated,
	}}
	if err := newReconciler(repo, syncer{}).Recovered(ctx, core.NodeSwitch, journalStore{}, view); err != nil {
		t.Fatal(err)
	}
	p, _ := repo.Payment(ctx, settled)
	if p.Status != core.StatusCompleted || len(p.Transitions) != 1 || p.Transitions[0].Cause != "recover" {
		t.Fatalf("settled payment = %+v", p)
	}
	if p, _ := repo.Payment(ctx, moving); p.Status != core.StatusPending || len(p.Transitions) != 1 {
		t.Fatalf("payment in flight = %+v", p)
	}
	if p, _ := repo.Payment(ctx, idle); len(p.Transitions) != 1 {
		t.Fatalf("payment already in the switch's state = %+v", p)
	}
	// The PSP holds nothing the read model shows.
	if err := newReconciler(faultyModel{repo, "unsettled"}, syncer{}).Recovered(ctx, core.NodePSP, journalStore{}, view); err != nil {
		t.Fatal(err)
	}
}

func TestReconcilerFailsRecoveryOnErrors(t *testing.T) {
	ctx := context.Background()
	corrupt := journalStore{records: [][]byte{{1}}}
	view := switchView{states: map[core.TxnID]core.SwitchState{repairTxn: core.SwitchCompleted}}
	cases := []struct {
		name  string
		fail  string
		sync  error
		node  core.NodeID
		store core.Storage
	}{
		{"projector stopped", "", api.ErrProjectorStopped, repairBank, repairJournal},
		{"mark", "mark", nil, repairBank, repairJournal},
		{"known accounts", "known", nil, repairBank, repairJournal},
		{"apply", "apply", nil, repairBank, repairJournal},
		{"corrupt journal", "", nil, repairBank, corrupt},
		{"switch projector stopped", "", api.ErrProjectorStopped, core.NodeSwitch, journalStore{}},
		{"unsettled", "unsettled", nil, core.NodeSwitch, journalStore{}},
		{"switch apply", "apply", nil, core.NodeSwitch, journalStore{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			repo := repairModel(t)
			if err := repo.CreatePayment(ctx, api.Payment{ID: repairTxn, Sandbox: recoveryTenant}); err != nil {
				t.Fatal(err)
			}
			r := newReconciler(faultyModel{Repo: repo, fail: c.fail}, syncer{err: c.sync})
			if err := r.Recovered(ctx, c.node, c.store, view); err == nil {
				t.Fatal("recovery succeeded")
			}
			if m, _ := repo.JournalMark(ctx, repairBank); m != 0 {
				t.Fatalf("mark moved to %d after a failed replay", m)
			}
		})
	}
}

// lossyModel is a read model whose writes fail as a lost connection makes
// them fail: the first Apply of more than one change, and then the first
// Apply that sets an outcome.
type lossyModel struct {
	repotest.Repo
	mu                     sync.Mutex
	batchLost, outcomeLost bool
}

func (m *lossyModel) Apply(ctx context.Context, changes []api.Change) error {
	m.mu.Lock()
	lose := !m.batchLost && len(changes) > 1
	m.batchLost = m.batchLost || lose
	if !lose && !m.outcomeLost && slices.ContainsFunc(changes, func(c api.Change) bool { return c.Kind == api.ChangeOutcome }) {
		lose, m.outcomeLost = true, true
	}
	m.mu.Unlock()
	if lose {
		return errModel
	}
	return m.Repo.Apply(ctx, changes)
}

// checkLostOutcomeRepaired fails the write of a payment's terminal
// transition and its outcome, and checks that the switch's recovery
// writes both: a terminal transition never lands without its outcome, and
// one that did, as before, gets its outcome from the repair.
func checkLostOutcomeRepaired(t *testing.T, repo repotest.Repo) {
	ctx := context.Background()
	sb := api.Sandbox{ID: recoveryTenant, CreatedAt: runtimetest.Start, ExpiresAt: runtimetest.Start.Add(time.Hour)}
	if err := repo.CreateSandbox(ctx, sb, api.KeyRecord{ID: "lost", Sandbox: sb.ID}, nil); err != nil {
		t.Fatal(err)
	}
	failed, landed := repairTxn, strangerTxn
	for _, txn := range []core.TxnID{failed, landed} {
		p := api.Payment{ID: txn, Sandbox: sb.ID, Payer: repairPayer, Payee: repairPayee, Amount: 1, CreatedAt: runtimetest.Start}
		if err := repo.CreatePayment(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	// The read model of landed lost its outcome before this fix.
	reversed := runtime.Transition{State: core.SwitchReversed, At: runtimetest.Start, Cause: "observed"}
	if err := repo.Apply(ctx, []api.Change{api.TransitionChange(landed, reversed)}); err != nil {
		t.Fatal(err)
	}
	m := &lossyModel{Repo: repo}
	p := api.NewProjector(m, nil, storeTimeout)
	for _, st := range []core.SwitchState{core.SwitchInitiated, core.SwitchFailed} {
		p.Record(&runtime.Observation{At: runtimetest.Start, Event: core.Event{Kind: core.EvTransition,
			Node: core.NodeSwitch, Txn: failed, StateTo: st.Code()}})
	}
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { p.Run(runCtx); close(done) }()
	defer func() { cancel(); <-done }()
	if err := p.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if !m.batchLost || !m.outcomeLost {
		t.Fatalf("no write was lost: batch %v, outcome %v", m.batchLost, m.outcomeLost)
	}
	view := switchView{states: map[core.TxnID]core.SwitchState{failed: core.SwitchFailed, landed: core.SwitchReversed}}
	if err := api.NewReconciler(repo, p, time.Now, storeTimeout).Recovered(ctx, core.NodeSwitch, journalStore{}, view); err != nil {
		t.Fatal(err)
	}
	for txn, want := range map[core.TxnID]core.PaymentStatus{failed: core.StatusFailed, landed: core.StatusReversed} {
		got, err := repo.Payment(ctx, txn)
		if err != nil {
			t.Fatal(err)
		}
		// The switch's state is the payment's last transition, once.
		n := 0
		for _, tr := range got.Transitions {
			if tr.State == view.states[txn] {
				n++
			}
		}
		if got.Status != want || n != 1 || got.Transitions[len(got.Transitions)-1].State != view.states[txn] {
			t.Fatalf("payment %d after repair = %+v, want %s", txn, got, want)
		}
	}
}

// TestLostOutcomeRepaired runs checkLostOutcomeRepaired on memrepo;
// TestLostOutcomeRepairedOnPostgreSQL runs it on pgrepo.
func TestLostOutcomeRepaired(t *testing.T) { checkLostOutcomeRepaired(t, memrepo.New()) }
