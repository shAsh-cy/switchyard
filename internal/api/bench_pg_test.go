//go:build pg

package api_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api/pgrepo/pgrepotest"
)

// BenchmarkCreatePaymentOnPostgres measures POST /v1/payments with pgrepo
// and the fake actors on memstore: the API's own database work per
// payment (idempotency record, cap, payment row, read model, stored
// response), without the actors' commits.
func BenchmarkCreatePaymentOnPostgres(b *testing.B) { benchPayments(b, pgrepotest.Open(b)) }
