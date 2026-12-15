package api

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"sync"
)

// paymentCount is what the server knows of a sandbox's payments for the
// per-sandbox cap: stored, the rows counted, and pending, the requests
// admitted that have not stored theirs yet. It lets a request below the
// cap pass without counting the rows again.
//
// stored is read from the repository when the count is first needed and
// again whenever stored+pending reaches the cap, so the refusal at the cap
// rests on the stored rows, not on this count. Between reads stored counts
// rows this server stores; a row stored by a repeat of a payment that
// another process started is counted at the next read. If the count is
// evicted from its cache while requests are pending, the next one reads
// the rows again without them, so the sandbox may briefly hold up to that
// many payments beyond its cap.
type paymentCount struct {
	mu      sync.Mutex
	loaded  bool
	stored  int
	pending int
}

// paymentSlot is one request's admission under the cap, ended by keep or
// release; a nil *paymentSlot holds no reservation.
type paymentSlot struct {
	count *paymentCount
}

// keep ends the reservation of a payment whose row this request stored,
// counting the row.
func (sl *paymentSlot) keep() { sl.end(1) }

// release ends the reservation of a request that stored no new row.
func (sl *paymentSlot) release() { sl.end(0) }

func (sl *paymentSlot) end(stored int) {
	if sl == nil {
		return
	}
	sl.count.mu.Lock()
	defer sl.count.mu.Unlock()
	sl.count.pending--
	sl.count.stored += stored
}

// admitPayment reserves room for a new payment under the sandbox's cap.
// Only a key the PSP does not know is refused at the cap: a repeat of an
// existing payment is answered even then, without a reservation. The
// rows are counted on the first payment of a sandbox and at the cap, and
// the PSP is asked only at the cap.
func (s *Server) admitPayment(ctx context.Context, c caller, req paymentRequest) (*paymentSlot, error) {
	pc := s.counts.getOrAdd(c.sandbox.ID, func() *paymentCount { return &paymentCount{} })
	pc.mu.Lock()
	if !pc.loaded || pc.stored+pc.pending >= s.cfg.PaymentsPerSandbox {
		// The rows of payments answered so far are in the read model once
		// it has caught up.
		s.catchUp(ctx)
		sctx, cancel := s.storeCtx(ctx)
		n, err := s.deps.Payments.CountPayments(sctx, c.sandbox.ID)
		cancel()
		if err != nil {
			pc.mu.Unlock()
			return nil, fmt.Errorf("api: count payments: %w", err)
		}
		pc.loaded, pc.stored = true, n
	}
	if pc.stored+pc.pending < s.cfg.PaymentsPerSandbox {
		pc.pending++
		pc.mu.Unlock()
		return &paymentSlot{count: pc}, nil
	}
	pc.mu.Unlock()
	known, err := s.knownKey(ctx, req)
	if err != nil || known {
		return nil, err
	}
	return nil, problem(http.StatusTooManyRequests, CodeSandboxLimit,
		"this sandbox has reached its limit of "+strconv.Itoa(s.cfg.PaymentsPerSandbox)+" payments")
}
