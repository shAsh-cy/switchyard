package ledger_test

import (
	"errors"
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/memstore"
)

var bank = core.FirstBank

func acct(n uint64) core.AccountID { return core.NewAccountID(bank, n) }

var (
	funding    = acct(core.AcctFunding)
	holds      = acct(core.AcctHolds)
	payable    = acct(core.AcctPayable)
	receivable = acct(core.AcctReceivable)
)

func mustUpdate(t testing.TB, s core.Storage, b *core.Batch) {
	t.Helper()
	if err := s.Update(b); err != nil {
		t.Fatal(err)
	}
	b.Reset()
}

func TestPostRefusals(t *testing.T) {
	l := ledger.New(bank)
	var b core.Batch
	c := acct(core.FirstCustomerAccount)
	if err := l.Open(c, 7, 0, &b); err != nil {
		t.Fatal(err)
	}
	if err := l.Post(ledger.Posting{From: funding, To: c, Amount: 100}, &b); err != nil {
		t.Fatal(err)
	}
	other := core.NewAccountID(core.BankNode(1), core.FirstCustomerAccount)
	tests := []struct {
		name string
		p    ledger.Posting
		want error
	}{
		{"zero amount", ledger.Posting{From: c, To: holds, Amount: 0}, ledger.ErrInvalidPosting},
		{"negative amount", ledger.Posting{From: c, To: holds, Amount: -1}, ledger.ErrInvalidPosting},
		{"self", ledger.Posting{From: c, To: c, Amount: 1}, ledger.ErrInvalidPosting},
		{"cross bank", ledger.Posting{From: c, To: other, Amount: 1}, ledger.ErrCrossBank},
		{"unknown", ledger.Posting{From: c, To: acct(99), Amount: 1}, core.ErrUnknownAccount},
		{"customer overdraft", ledger.Posting{From: c, To: holds, Amount: 101}, core.ErrInsufficientFunds},
		{"holds overdraft", ledger.Posting{From: holds, To: payable, Amount: 1}, core.ErrInsufficientFunds},
		{"overflow", ledger.Posting{From: receivable, To: c, Amount: core.Paise(1<<63 - 1)}, core.ErrOverflow},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			n := b.Len()
			if err := l.Post(tc.p, &b); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if b.Len() != n {
				t.Fatal("refused posting staged operations")
			}
			if bal, _ := l.Balance(c); bal != 100 {
				t.Fatalf("balance changed to %d", bal)
			}
		})
	}
	if err := l.Open(c, 7, 0, &b); !errors.Is(err, ledger.ErrAccountExists) {
		t.Fatalf("reopen: %v", err)
	}
	if err := l.Open(holds, 0, 0, &b); !errors.Is(err, core.ErrUnknownAccount) {
		t.Fatalf("open system account: %v", err)
	}
	if err := l.Open(other, 0, 0, &b); !errors.Is(err, ledger.ErrCrossBank) {
		t.Fatalf("open foreign account: %v", err)
	}
	if ten, ok := l.Tenant(c); !ok || ten != 7 {
		t.Fatalf("tenant = %d %v", ten, ok)
	}
}

func TestRecordRoundTrip(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		r := ledger.Record{
			Seq: rapid.Uint64().Draw(t, "seq"),
			Posting: ledger.Posting{
				Txn:    core.TxnID(rapid.Uint64().Draw(t, "txn")),
				From:   core.AccountID(rapid.Uint64().Draw(t, "from")),
				To:     core.AccountID(rapid.Uint64().Draw(t, "to")),
				Amount: core.Paise(rapid.Int64().Draw(t, "amount")),
				Kind:   core.MsgKind(rapid.Uint8().Draw(t, "kind")),
			},
		}
		copy(r.Prev[:], rapid.SliceOfN(rapid.Byte(), 32, 32).Draw(t, "prev"))
		enc := ledger.AppendRecord(nil, &r)
		if len(enc) != ledger.RecordSize {
			t.Fatalf("size %d", len(enc))
		}
		var got ledger.Record
		if err := ledger.DecodeRecord(enc, &got); err != nil {
			t.Fatal(err)
		}
		if got != r {
			t.Fatalf("got %+v want %+v", got, r)
		}
		bad := append([]byte(nil), enc...)
		bad[rapid.IntRange(2, 7).Draw(t, "pad")] = 1
		if err := ledger.DecodeRecord(bad, &got); !errors.Is(err, core.ErrCorrupt) {
			t.Fatalf("nonzero padding accepted: %v", err)
		}
	})
}

// model checks the ledger against a plain map of balances.
type model struct {
	l        *ledger.Ledger
	store    *memstore.Store
	balances map[core.AccountID]core.Paise
	accounts []core.AccountID
	batch    core.Batch
}

func newModel() *model {
	m := &model{l: ledger.New(bank), store: memstore.New(), balances: map[core.AccountID]core.Paise{}}
	m.accounts = []core.AccountID{funding, holds, payable, receivable}
	return m
}

func (m *model) open(t *rapid.T) {
	a := acct(core.FirstCustomerAccount + uint64(len(m.accounts)))
	if err := m.l.Open(a, 0, 0, &m.batch); err != nil {
		t.Fatal(err)
	}
	m.accounts = append(m.accounts, a)
	amt := core.Paise(rapid.Int64Range(1, int64(core.MaxPaymentAmount)).Draw(t, "opening"))
	m.post(t, ledger.Posting{From: funding, To: a, Amount: amt})
}

func (m *model) post(t *rapid.T, p ledger.Posting) {
	err := m.l.Post(p, &m.batch)
	nonNeg := func(a core.AccountID) bool { k := a.Kind(); return k == core.KindCustomer || k == core.KindHolds }
	wantErr := m.balances[p.From]-p.Amount < 0 && nonNeg(p.From)
	if p.Amount <= 0 || p.From == p.To {
		wantErr = true
	}
	if wantErr != (err != nil) {
		t.Fatalf("post %+v: err = %v, want error %v", p, err, wantErr)
	}
	if err == nil {
		m.balances[p.From] -= p.Amount
		m.balances[p.To] += p.Amount
	}
	if rapid.Bool().Draw(t, "commit") {
		if err := m.store.Update(&m.batch); err != nil {
			t.Fatal(err)
		}
		m.batch.Reset()
	}
}

func (m *model) check(t *rapid.T) {
	var sum core.Paise
	m.l.Balances(func(a core.AccountID, bal core.Paise) {
		sum += bal
		if bal != m.balances[a] {
			t.Fatalf("account %d = %d, model %d", uint64(a), bal, m.balances[a])
		}
		if k := a.Kind(); (k == core.KindCustomer || k == core.KindHolds) && bal < 0 {
			t.Fatalf("account %d negative: %d", uint64(a), bal)
		}
	})
	if sum != 0 {
		t.Fatalf("trial balance %d", sum)
	}
}

func TestLedgerProperties(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		m := newModel()
		m.open(t)
		steps := rapid.IntRange(1, 60).Draw(t, "steps")
		for i := 0; i < steps; i++ {
			if rapid.IntRange(0, 9).Draw(t, "op") == 0 {
				m.open(t)
			} else {
				from := rapid.SampledFrom(m.accounts).Draw(t, "from")
				to := rapid.SampledFrom(m.accounts).Draw(t, "to")
				amt := core.Paise(rapid.Int64Range(-2, int64(core.MaxPaymentAmount)).Draw(t, "amount"))
				m.post(t, ledger.Posting{Txn: core.TxnID(i), From: from, To: to, Amount: amt, Kind: core.MsgDebitReserve})
			}
			m.check(t)
		}
		if err := m.store.Update(&m.batch); err != nil {
			t.Fatal(err)
		}
		if err := ledger.VerifyJournal(m.store); err != nil {
			t.Fatal(err)
		}
		restored := ledger.New(bank)
		err := m.store.Load(func(k core.Key, v []byte) error {
			_, err := restored.Restore(k, v)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if restored.Seq() != m.l.Seq() {
			t.Fatalf("restored seq %d, want %d", restored.Seq(), m.l.Seq())
		}
		m.l = restored
		m.check(t)
	})
}

func TestVerifyJournalDetectsTampering(t *testing.T) {
	build := func() *memstore.Store {
		s := memstore.New()
		l := ledger.New(bank)
		var b core.Batch
		c := acct(core.FirstCustomerAccount)
		_ = l.Open(c, 0, 0, &b)
		_ = l.Post(ledger.Posting{From: funding, To: c, Amount: 500}, &b)
		_ = l.Post(ledger.Posting{Txn: 1, From: c, To: holds, Amount: 200, Kind: core.MsgDebitReserve}, &b)
		mustUpdate(t, s, &b)
		_ = l.Post(ledger.Posting{Txn: 1, From: holds, To: payable, Amount: 200, Kind: core.MsgDebitCommit}, &b)
		mustUpdate(t, s, &b)
		return s
	}
	if err := ledger.VerifyJournal(build()); err != nil {
		t.Fatalf("clean journal: %v", err)
	}
	if err := ledger.VerifyJournal(memstore.New()); err != nil {
		t.Fatalf("empty journal: %v", err)
	}
	tamper := []struct {
		name string
		edit func(s *memstore.Store)
	}{
		{"balance changed", func(s *memstore.Store) {
			var b core.Batch
			b.Put(core.Key{Space: core.SpaceAccount, ID: uint64(acct(core.FirstCustomerAccount))}, make([]byte, 16))
			_ = s.Update(&b)
		}},
		{"extra record", func(s *memstore.Store) {
			var b core.Batch
			b.Append(ledger.AppendRecord(nil, &ledger.Record{Seq: 4, Posting: ledger.Posting{From: funding, To: holds, Amount: 1}}))
			_ = s.Update(&b)
		}},
		{"head removed", func(s *memstore.Store) {
			var b core.Batch
			b.Delete(core.Key{Space: core.SpaceMeta, ID: ledger.HeadID})
			_ = s.Update(&b)
		}},
	}
	for _, tc := range tamper {
		t.Run(tc.name, func(t *testing.T) {
			s := build()
			tc.edit(s)
			if err := ledger.VerifyJournal(s); !errors.Is(err, core.ErrCorrupt) {
				t.Fatalf("err = %v, want ErrCorrupt", err)
			}
		})
	}
}

func TestPostDoesNotAllocate(t *testing.T) {
	l := ledger.New(bank)
	var b core.Batch
	c := acct(core.FirstCustomerAccount)
	_ = l.Open(c, 0, 0, &b)
	_ = l.Post(ledger.Posting{From: funding, To: c, Amount: 1 << 40}, &b)
	b.Reset()
	allocs := testing.AllocsPerRun(100, func() {
		b.Reset()
		if err := l.Post(ledger.Posting{Txn: 1, From: c, To: holds, Amount: 1, Kind: core.MsgDebitReserve}, &b); err != nil {
			t.Fatal(err)
		}
	})
	if allocs != 0 {
		t.Fatalf("Post allocates %.1f times", allocs)
	}
}

// TestCheckRefusalDoesNotAllocate: a bank declines a payment it cannot
// fund on the hot path, so the refusal carries no formatted context.
func TestCheckRefusalDoesNotAllocate(t *testing.T) {
	l := ledger.New(bank)
	var b core.Batch
	c := acct(core.FirstCustomerAccount)
	_ = l.Open(c, 0, 0, &b)
	p := ledger.Posting{Txn: 1, From: c, To: holds, Amount: 1, Kind: core.MsgDebitReserve}
	allocs := testing.AllocsPerRun(100, func() {
		if err := l.Check(p); !errors.Is(err, core.ErrInsufficientFunds) {
			t.Fatal(err)
		}
	})
	if allocs != 0 {
		t.Fatalf("a refused Check allocates %.1f times", allocs)
	}
	if err := l.Post(p, &b); !errors.Is(err, core.ErrInsufficientFunds) || err.Error() == core.ErrInsufficientFunds.Error() {
		t.Fatalf("Post refusal %v, want it wrapped with context", err)
	}
}

func TestOpeningRecorded(t *testing.T) {
	l := ledger.New(bank)
	var b core.Batch
	c := acct(core.FirstCustomerAccount)
	if err := l.Open(c, 7, 250, &b); err != nil {
		t.Fatal(err)
	}
	if got, ok := l.Opening(c); !ok || got != 250 {
		t.Fatalf("opening = %d, %v", got, ok)
	}
	s := memstore.New()
	mustUpdate(t, s, &b)
	r := ledger.New(bank)
	if err := s.Load(func(k core.Key, v []byte) error { _, err := r.Restore(k, v); return err }); err != nil {
		t.Fatal(err)
	}
	if got, ok := r.Opening(c); !ok || got != 250 {
		t.Fatalf("restored opening = %d, %v", got, ok)
	}
	// A value written before the opening balance was recorded is 16 bytes.
	legacy := make([]byte, 16)
	legacy[0], legacy[8] = 9, 7
	if ok, err := r.Restore(core.Key{Space: core.SpaceAccount, ID: uint64(c)}, legacy); !ok || err != nil {
		t.Fatalf("restore legacy: %v, %v", ok, err)
	}
	if _, ok := r.Opening(c); ok {
		t.Fatal("legacy opening reported as known")
	}
	if tenant, _ := r.Tenant(c); tenant != 7 {
		t.Fatalf("legacy tenant = %d", tenant)
	}
}
