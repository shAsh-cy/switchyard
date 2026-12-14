package api_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/runtime"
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

func (m faultyModel) UnsettledPayments(ctx context.Context) (map[core.TxnID]core.SwitchState, error) {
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
	if err := repo.AppendTransition(ctx, idle, runtime.Transition{State: core.SwitchInitiated}); err != nil {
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
