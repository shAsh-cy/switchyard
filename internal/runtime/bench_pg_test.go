//go:build pg

package runtime_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// BenchmarkPaymentOnPostgres measures one payment at a time on the
// internal/core actors with pgstore, from ClientPay until the PSP holds
// the terminal status. Timers fire as soon as the deployment is idle, so
// the PSP's status poll adds no wait and the time is that of the
// payment's sequential durable commits plus the runtime's own work.
func BenchmarkPaymentOnPostgres(b *testing.B) {
	d := runtimetest.DeployOn(b, runtimetest.RealRoles(), nil, runtimetest.PGStores(b))
	d.OpenAccount(b, alice, opening, tenant)
	d.OpenAccount(b, bob, opening, tenant)
	var key core.IdemKey
	for b.Loop() {
		key++
		txn := d.Pay(b, core.Message{Key: key, Fingerprint: core.Fingerprint(key), Payer: alice, Payee: bob,
			Amount: 1, Tenant: tenant})
		tr := d.Settle(b, txn)
		if st := tr.Status(); st != core.StatusCompleted {
			b.Fatalf("payment %d: %s", key, st)
		}
	}
}
