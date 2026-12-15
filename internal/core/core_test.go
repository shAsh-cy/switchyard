package core_test

import (
	"errors"
	"math"
	"math/big"
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestPaiseAddSubOverflow(t *testing.T) {
	tests := []struct {
		name   string
		a, b   core.Paise
		add    core.Paise
		addErr bool
		sub    core.Paise
		subErr bool
	}{
		{"small", 5, 3, 8, false, 2, false},
		{"max plus one", math.MaxInt64, 1, 0, true, math.MaxInt64 - 1, false},
		{"min minus one", math.MinInt64, -1, 0, true, math.MinInt64 + 1, false},
		{"min minus plus", math.MinInt64, 1, math.MinInt64 + 1, false, 0, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := tc.a.Add(tc.b)
			if (err != nil) != tc.addErr || (err == nil && got != tc.add) {
				t.Fatalf("Add = %d, %v", got, err)
			}
			if err != nil && !errors.Is(err, core.ErrOverflow) {
				t.Fatalf("Add error = %v", err)
			}
			got, err = tc.a.Sub(tc.b)
			if (err != nil) != tc.subErr || (err == nil && got != tc.sub) {
				t.Fatalf("Sub = %d, %v", got, err)
			}
		})
	}
}

func TestPaiseAddMatchesBigArithmetic(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		a := core.Paise(rapid.Int64().Draw(t, "a"))
		b := core.Paise(rapid.Int64().Draw(t, "b"))
		want := new(big.Int).Add(big.NewInt(int64(a)), big.NewInt(int64(b)))
		got, err := a.Add(b)
		if want.IsInt64() != (err == nil) {
			t.Fatalf("%d + %d: overflow detection wrong (err=%v)", a, b, err)
		}
		if err == nil && int64(got) != want.Int64() {
			t.Fatalf("%d + %d = %d, want %s", a, b, got, want)
		}
		want.Sub(big.NewInt(int64(a)), big.NewInt(int64(b)))
		got, err = a.Sub(b)
		if want.IsInt64() != (err == nil) || (err == nil && int64(got) != want.Int64()) {
			t.Fatalf("%d - %d = %d, %v; want %s", a, b, got, err, want)
		}
	})
}

func TestPaiseString(t *testing.T) {
	cases := map[core.Paise]string{0: "0.00", 5: "0.05", 50000: "500.00", -1234: "-12.34",
		math.MinInt64: "-92233720368547758.08"}
	for p, want := range cases {
		if got := p.String(); got != want {
			t.Errorf("%d.String() = %q, want %q", int64(p), got, want)
		}
	}
}

func TestMsgIDRoundTrip(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		txn := core.TxnID(rapid.Uint64Max(1<<56-1).Draw(t, "txn"))
		step := core.Step(rapid.Uint8().Draw(t, "step"))
		id := core.MsgIDFor(txn, step)
		if id.Txn() != txn || id.Step() != step {
			t.Fatalf("MsgIDFor(%d,%d) round trip = %d,%d", txn, step, id.Txn(), id.Step())
		}
	})
}

func TestAccountID(t *testing.T) {
	a := core.NewAccountID(core.BankNode(1), 42)
	if a.Bank() != core.BankNode(1) || a.Number() != 42 || a.Kind() != core.KindCustomer {
		t.Fatalf("account = %v %v %v", a.Bank(), a.Number(), a.Kind())
	}
	if core.NewAccountID(core.FirstBank, core.AcctHolds).Kind() != core.KindHolds {
		t.Fatal("holds kind")
	}
	for n := range core.FirstCustomerAccount + 1 {
		a := core.NewAccountID(core.FirstBank, n)
		want := n == core.AcctHolds || n >= core.FirstCustomerAccount
		if a.NonNegative() != want {
			t.Errorf("account %d: NonNegative %v", n, a.NonNegative())
		}
	}
}

func TestMessageCodecRoundTrip(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		m := core.Message{
			ID:          core.MsgID(rapid.Uint64().Draw(t, "id")),
			Txn:         core.TxnID(rapid.Uint64().Draw(t, "txn")),
			Amount:      core.Paise(rapid.Int64().Draw(t, "amt")),
			Payer:       core.AccountID(rapid.Uint64().Draw(t, "payer")),
			Payee:       core.AccountID(rapid.Uint64().Draw(t, "payee")),
			Key:         core.IdemKey(rapid.Uint64().Draw(t, "key")),
			Fingerprint: core.Fingerprint(rapid.Uint64().Draw(t, "fp")),
			Tenant:      core.TenantID(rapid.Uint64().Draw(t, "tenant")),
			Kind:        core.MsgKind(rapid.Uint8().Draw(t, "kind")),
			From:        core.NodeID(rapid.Uint8().Draw(t, "from")),
			To:          core.NodeID(rapid.Uint8().Draw(t, "to")),
			Result:      core.Result(rapid.Uint8().Draw(t, "res")),
			Reason:      core.Reason(rapid.Uint8().Draw(t, "reason")),
			Status:      core.PaymentStatus(rapid.Uint8().Draw(t, "status")),
		}
		copy(m.Tag[:], rapid.SliceOfN(rapid.Byte(), core.TagSize, core.TagSize).Draw(t, "tag"))
		b := m.AppendBinary(nil)
		if len(b) != core.EncodedSize {
			t.Fatalf("encoded size %d", len(b))
		}
		var got core.Message
		if err := core.DecodeMessage(b, &got); err != nil {
			t.Fatal(err)
		}
		if got != m {
			t.Fatalf("round trip mismatch:\n got %+v\nwant %+v", got, m)
		}
	})
}

func TestDecodeRejectsMalformed(t *testing.T) {
	var m core.Message
	good := (&core.Message{Kind: core.MsgPay}).AppendBinary(nil)
	bad := append([]byte(nil), good...)
	bad[0] = 99
	for name, b := range map[string][]byte{"short": good[:10], "version": bad} {
		if err := core.DecodeMessage(b, &m); !errors.Is(err, core.ErrCodec) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestBatchOpsSurviveGrowth(t *testing.T) {
	var b core.Batch
	for i := 0; i < 100; i++ {
		b.Put(core.Key{Space: core.SpaceMeta, ID: uint64(i)}, []byte{byte(i), byte(i)})
	}
	for i := 0; i < b.Len(); i++ {
		op := b.Op(i)
		if op.Key.ID != uint64(i) || len(op.Value) != 2 || op.Value[0] != byte(i) {
			t.Fatalf("op %d = %+v", i, op)
		}
	}
	b.Reset()
	if b.Len() != 0 {
		t.Fatal("reset")
	}
}

func TestKeyOrder(t *testing.T) {
	a := core.Key{Space: core.SpaceAccount, ID: 9}
	b := core.Key{Space: core.SpaceTxn, ID: 1}
	if !a.Less(b) || b.Less(a) {
		t.Fatal("space must dominate id")
	}
	if string(a.AppendKey(nil)) >= string(b.AppendKey(nil)) {
		t.Fatal("encoded keys must sort like Less")
	}
}

func TestEnumNames(t *testing.T) {
	if core.SwitchCreditUncertain.String() != "CREDIT_UNCERTAIN" || core.MsgCreditCancel.String() != "CreditCancel" ||
		core.BankNode(1).String() != "bank2" || core.InvI3.String() != "I3 atomicity" {
		t.Fatal("names")
	}
}

// TestStatusMaps pins the status each switch and PSP state reports and the
// switch states whose outcome is decided.
func TestStatusMaps(t *testing.T) {
	decided := map[core.SwitchState]bool{
		core.SwitchCreditPosted: true, core.SwitchCompleted: true, core.SwitchFailed: true, core.SwitchReversed: true,
	}
	for st := core.SwitchNone; st <= core.SwitchReversed; st++ {
		if st.Decided() != decided[st] || st.Decided() != st.Status().Terminal() {
			t.Errorf("%s: Decided %v, status %s", st, st.Decided(), st.Status())
		}
	}
	psp := map[core.PSPState]core.PaymentStatus{
		core.PSPNone: core.StatusUnknown, core.PSPSubmitted: core.StatusPending, core.PSPPending: core.StatusPending,
		core.PSPCompleted: core.StatusCompleted, core.PSPFailed: core.StatusFailed, core.PSPReversed: core.StatusReversed,
	}
	for st, want := range psp {
		if got := st.Status(); got != want || got.Terminal() != st.Terminal() {
			t.Errorf("%s: status %s, want %s", st, got, want)
		}
	}
}

// TestFNV1a checks the published FNV-1a 64 test vectors and that writing in
// parts hashes like writing at once.
func TestFNV1a(t *testing.T) {
	for in, want := range map[string]uint64{"": 0xcbf29ce484222325, "a": 0xaf63dc4c8601ec8c, "foobar": 0x85944171f73967e8} {
		if got := core.FNV1a64([]byte(in)); got != want {
			t.Errorf("FNV1a64(%q) = %#x, want %#x", in, got, want)
		}
	}
	h := core.NewFNV1a()
	h.Write([]byte("foo"))
	h.Write([]byte("bar"))
	if h.Sum64() != core.FNV1a64([]byte("foobar")) {
		t.Fatal("incremental hash differs")
	}
}

// TestSlab checks that a Slab hands out distinct zeroed values, reuses a
// freed one zeroed, and allocates once per chunk.
func TestSlab(t *testing.T) {
	var s core.Slab[[2]uint64]
	a, b := s.New(), s.New()
	if a == b || *a != [2]uint64{} || *b != [2]uint64{} {
		t.Fatal("New returned a shared or dirty value")
	}
	a[0] = 7
	s.Free(a)
	if c := s.New(); c != a || *c != [2]uint64{} {
		t.Fatal("New did not reuse the freed value zeroed")
	}
	allocs := testing.AllocsPerRun(10, func() {
		for range 64 {
			_ = s.New()
		}
	})
	if allocs > 1 {
		t.Fatalf("64 values took %.0f allocations", allocs)
	}
}
