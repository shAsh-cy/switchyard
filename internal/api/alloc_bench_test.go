package api

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// BenchmarkKeyDigests computes the digests of one payment request: the
// API key check and the PSP's idempotency key.
func BenchmarkKeyDigests(b *testing.B) {
	secret := make([]byte, keySecretSize)
	k := KeyRecord{MAC: mac(pepper, labelKey, secret)}
	b.ReportAllocs()
	for b.Loop() {
		if !pepper.verify(k, secret) {
			b.Fatal("verify failed")
		}
		_ = pepper.idemHash("0123456789abcdef", "order-12345")
	}
}

// BenchmarkFingerprint computes one request's fingerprint.
func BenchmarkFingerprint(b *testing.B) {
	req := paymentRequest{payer: core.NewAccountID(0, 1<<20), payee: core.NewAccountID(1, 1<<21), amount: 100,
		scenario: runtime.ScenarioCreditTimeout}
	b.ReportAllocs()
	for b.Loop() {
		_ = req.fingerprint()
	}
}

// BenchmarkFormatID formats one public identifier.
func BenchmarkFormatID(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		_ = FormatPayment(core.TxnID(0xfe00000000000009))
	}
}
