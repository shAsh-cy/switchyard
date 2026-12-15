package api

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

var pepper = newSecrets(bytes.Repeat([]byte{7}, MinPepperSize))

func TestKeyRoundTrip(t *testing.T) {
	token, rec, err := pepper.newKey(rand.Reader, 42)
	if err != nil {
		t.Fatal(err)
	}
	id, secret, ok := parseToken(token)
	if !ok || id != rec.ID || !pepper.verify(rec, secret) {
		t.Fatalf("token %q does not verify", token)
	}
	if bytes.Contains(rec.MAC[:], secret) || strings.Contains(token, string(rec.MAC[:])) {
		t.Fatal("stored record leaks the secret")
	}
	other := newSecrets(bytes.Repeat([]byte{8}, MinPepperSize))
	if other.verify(rec, secret) {
		t.Fatal("a different pepper verified the key")
	}
	secret[0] ^= 1
	if pepper.verify(rec, secret) {
		t.Fatal("a wrong secret verified")
	}
}

func TestParseTokenRejects(t *testing.T) {
	good, _, _ := pepper.newKey(rand.Reader, 1)
	bad := []string{
		"", "sk_sbx_", strings.TrimPrefix(good, "sk_"), strings.ToUpper(good), good + "0",
		strings.Replace(good, "_", "-", 3), good[:len(good)-1] + "g",
	}
	for _, tok := range bad {
		if _, _, ok := parseToken(tok); ok {
			t.Errorf("parsed %q", tok)
		}
	}
}

func TestIdemHashScopedToKey(t *testing.T) {
	a, b := pepper.idemHash("k1", "order-1"), pepper.idemHash("k2", "order-1")
	if a == b || a == 0 || a != pepper.idemHash("k1", "order-1") {
		t.Fatal("idempotency hash not scoped to the API key or not stable")
	}
	// The separator keeps ("k1", "1order") apart from ("k11", "order").
	if pepper.idemHash("k1", "1order") == pepper.idemHash("k11", "order") {
		t.Fatal("ambiguous concatenation")
	}
}

func TestLimiter(t *testing.T) {
	now := time.Unix(0, 0)
	l := newLimiter(Rate{PerSecond: 2, Burst: 2}, 2, func() time.Time { return now })
	for range 2 {
		if ok, _ := l.allow("a"); !ok {
			t.Fatal("burst refused")
		}
	}
	ok, after := l.allow("a")
	if ok || after != 500*time.Millisecond {
		t.Fatalf("third = %v after %v", ok, after)
	}
	now = now.Add(500 * time.Millisecond)
	if ok, _ := l.allow("a"); !ok {
		t.Fatal("token not refilled")
	}
	l.allow("b")
	// The table is full of partly used buckets: a third key evicts the least
	// recently used one, "a", instead of being refused.
	if ok, _ := l.allow("c"); !ok {
		t.Fatal("a new key was refused because the table is full")
	}
	if len(l.buckets.entries) != 2 || l.buckets.entries["a"] != nil {
		t.Fatalf("limiter holds %d buckets, a kept: %v", len(l.buckets.entries), l.buckets.entries["a"] != nil)
	}
	// "b" was used more recently than "a", so it keeps its drained bucket.
	l.allow("b")
	if ok, _ := l.allow("b"); ok {
		t.Fatal("the most recently used bucket was evicted")
	}
}

func TestIDs(t *testing.T) {
	id := FormatPayment(0xabc)
	if id != "txn_0000000000000abc" {
		t.Fatalf("id = %s", id)
	}
	if v, ok := ParsePayment(id); !ok || v != 0xabc {
		t.Fatal("round trip failed")
	}
	for _, s := range []string{"txn_0000000000000ABC", "txn_000000000000abc", "acc_0000000000000abc", "txn_+000000000000abc"} {
		if _, ok := ParsePayment(s); ok {
			t.Errorf("parsed %q", s)
		}
	}
}

// TestFingerprintFormIsStable checks the canonical form against the one
// earlier servers hashed with fmt: the PSP keeps fingerprints across
// upgrades, so a repeat sent after one must match.
func TestFingerprintFormIsStable(t *testing.T) {
	for i, req := range []paymentRequest{
		{payer: 1, payee: 2, amount: 1},
		{payer: core.NewAccountID(2, 1<<55), payee: core.AccountID(1<<64 - 1), amount: core.MaxPaymentAmount,
			scenario: runtime.ScenarioCreditResultLost},
	} {
		canon := fmt.Sprintf("payer=%s\npayee=%s\namount=%d\nscenario=%s\n",
			fmt.Sprintf("acc_%016x", uint64(req.payer)), fmt.Sprintf("acc_%016x", uint64(req.payee)), int64(req.amount), req.scenario)
		sum := sha256.Sum256([]byte(canon))
		if want := core.Fingerprint(binary.BigEndian.Uint64(sum[:8])); req.fingerprint() != want {
			t.Fatalf("request %d: fingerprint %x, want %x", i, req.fingerprint(), want)
		}
		if got, want := FormatAccount(req.payer), fmt.Sprintf("acc_%016x", uint64(req.payer)); got != want {
			t.Fatalf("FormatAccount = %q, want %q", got, want)
		}
	}
}
