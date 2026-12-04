package api

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Idempotency-Key limits (api/openapi.yaml IdempotencyKey).
const maxIdemKeyLen = 64

type paymentRequestJSON struct {
	Payer    *string `json:"payer"`
	Payee    *string `json:"payee"`
	Amount   *int64  `json:"amount"`
	Scenario *string `json:"scenario"`
}

// paymentRequest is a validated payment request.
type paymentRequest struct {
	payer, payee core.AccountID
	amount       core.Paise
	scenario     runtime.Scenario
}

// fingerprint is the SHA-256 of the canonical form of the request. The
// canonical form names every field, the default scenario included, so two
// bodies that mean the same payment have the same fingerprint.
func (p paymentRequest) fingerprint() [32]byte {
	canon := fmt.Sprintf("payer=%s\npayee=%s\namount=%d\nscenario=%s\n",
		FormatAccount(p.payer), FormatAccount(p.payee), int64(p.amount), p.scenario)
	return sha256.Sum256([]byte(canon))
}

type transitionJSON struct {
	State string `json:"state"`
	At    string `json:"at"`
	Cause string `json:"cause,omitempty"`
}

type paymentJSON struct {
	ID          string           `json:"id"`
	Status      string           `json:"status"`
	Payer       string           `json:"payer"`
	Payee       string           `json:"payee"`
	Amount      int64            `json:"amount"`
	Scenario    string           `json:"scenario"`
	CreatedAt   string           `json:"created_at"`
	Transitions []transitionJSON `json:"transitions"`
}

func paymentBody(p Payment) ([]byte, error) {
	out := paymentJSON{ID: FormatPayment(p.ID), Status: statusName(p.Status), Payer: FormatAccount(p.Payer),
		Payee: FormatAccount(p.Payee), Amount: int64(p.Amount), Scenario: p.Scenario.String(),
		CreatedAt: formatTime(p.CreatedAt), Transitions: make([]transitionJSON, 0, len(p.Transitions))}
	for _, t := range p.Transitions {
		out.Transitions = append(out.Transitions, transitionJSON{State: t.State.String(), At: formatTime(t.At), Cause: t.Cause})
	}
	b, err := json.Marshal(out)
	if err != nil {
		return nil, fmt.Errorf("api: encode payment: %w", err)
	}
	return b, nil
}

// statusName maps a status to the API's Status enum. Anything not terminal
// is PENDING.
func statusName(st core.PaymentStatus) string {
	if st.Terminal() {
		return st.String()
	}
	return core.StatusPending.String()
}

func invalid(detail string) *Problem {
	return problem(http.StatusUnprocessableEntity, CodeValidationFailed, detail)
}

func (j paymentRequestJSON) validate() (paymentRequest, error) {
	if j.Payer == nil || j.Payee == nil || j.Amount == nil {
		return paymentRequest{}, invalid("payer, payee, and amount are required")
	}
	var req paymentRequest
	var ok bool
	if req.payer, ok = ParseAccount(*j.Payer); !ok {
		return req, invalid("payer must be acc_ followed by 16 lowercase hex digits")
	}
	if req.payee, ok = ParseAccount(*j.Payee); !ok {
		return req, invalid("payee must be acc_ followed by 16 lowercase hex digits")
	}
	if req.payer == req.payee {
		return req, invalid("payer and payee must differ")
	}
	if *j.Amount < 1 || core.Paise(*j.Amount) > core.MaxPaymentAmount {
		return req, invalid(fmt.Sprintf("amount must be 1 to %d paise", int64(core.MaxPaymentAmount)))
	}
	req.amount = core.Paise(*j.Amount)
	if j.Scenario != nil {
		if req.scenario, ok = runtime.ParseScenario(*j.Scenario); !ok {
			return req, invalid("unknown scenario")
		}
	}
	return req, nil
}

func validIdemKey(k string) bool {
	if k == "" || len(k) > maxIdemKeyLen {
		return false
	}
	for _, c := range k {
		ok := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '_' || c == '.' || c == ':' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}

// createPayment handles POST /v1/payments.
func (s *Server) createPayment(w http.ResponseWriter, r *http.Request) error {
	t := s.newTiming()
	at := t.now()
	c, err := s.authenticate(r)
	if err != nil {
		return err
	}
	idemKey := r.Header.Get("Idempotency-Key")
	if !validIdemKey(idemKey) {
		return problem(http.StatusBadRequest, CodeBadRequest,
			"Idempotency-Key header is required: 1 to 64 characters from A-Z a-z 0-9 _ . : -")
	}
	wait, err := s.parseWait(r, s.cfg.DefaultWait)
	if err != nil {
		return err
	}
	var body paymentRequestJSON
	if err := s.decodeJSON(w, r, &body); err != nil {
		return err
	}
	req, err := body.validate()
	if err != nil {
		return err
	}
	if err := s.authorize(r.Context(), c, req.payer, req.payee); err != nil {
		return err
	}
	t.mark("auth", at)
	rec := IdemRecord{KeyID: c.key.ID, Key: idemKey, Hash: s.secrets.idemHash(c.key.ID, idemKey),
		Fingerprint: req.fingerprint(), LockedUntil: s.deps.Now().Add(s.cfg.LockTimeout())}
	return s.idempotent(w, r, rec, t, func(ctx context.Context) (execResult, error) {
		return s.executePayment(ctx, c, rec, req, wait, t)
	})
}

// authorize checks that both accounts belong to the caller's sandbox. The
// banks check again through the message's tenant.
func (s *Server) authorize(ctx context.Context, c caller, accts ...core.AccountID) error {
	for _, id := range accts {
		a, err := s.account(ctx, id)
		if errors.Is(err, ErrNotFound) || (err == nil && a.Sandbox != c.sandbox.ID) {
			return problem(http.StatusForbidden, CodeForbidden, FormatAccount(id)+" is not an account of this sandbox")
		}
		if err != nil {
			return fmt.Errorf("api: account: %w", err)
		}
	}
	return nil
}

// errClientGone answers a request whose client went away before its
// payment finished. Nobody reads it; the key is already free for a retry.
var errClientGone = retryLater(http.StatusServiceUnavailable, CodeUnavailable,
	"the request was cancelled; retry with the same Idempotency-Key", time.Second)

// idempotent runs exec at most once per idempotency record and stores its
// response; repeats get the stored response.
//
// The record stays locked until rec.LockedUntil, which LockTimeout puts
// past the end of this call: exec runs under a deadline of execTimeout, and
// Begin and Complete under StoreTimeout each. So a retry takes the record
// over only once this request has stopped working on it. Begin ignores the
// client's cancellation, because a commit cut short would leave the record
// locked with an unknown outcome. If the client goes away, the record is
// released instead of completed, so that its retry runs the payment again
// at once (the PSP deduplicates it by key) instead of waiting for the lock.
//
// The response leaves only once it is stored and the read model holds
// everything the response reports, so a repeat and a later read agree with
// it, and once the result's confirm, if any, has returned. The two writes
// and confirm run at the same time.
func (s *Server) idempotent(w http.ResponseWriter, r *http.Request, rec IdemRecord, t *paymentTiming,
	exec func(ctx context.Context) (execResult, error)) error {
	ctx, cancel := s.storeCtx(context.WithoutCancel(r.Context()))
	at := t.now()
	got, outcome, err := s.deps.Idempotency.Begin(ctx, rec, s.deps.Now())
	t.mark("idem-begin", at)
	cancel()
	if err != nil {
		return fmt.Errorf("api: idempotency: %w", err)
	}
	switch outcome {
	case BeginReplay:
		w.Header().Set("Idempotent-Replayed", "true")
		writeJSON(w, got.Response.Status, got.Response.Body)
		return nil
	case BeginMismatch:
		return problem(http.StatusUnprocessableEntity, CodeIdemMismatch, "this Idempotency-Key was used with a different request body")
	case BeginInFlight:
		return retryLater(http.StatusConflict, CodeIdemInUse, "a request with this Idempotency-Key is in progress",
			got.LockedUntil.Sub(s.deps.Now()))
	case BeginCollision:
		return problem(http.StatusConflict, CodeIdemInUse, "this Idempotency-Key cannot be used; choose another")
	case BeginAcquired:
	}
	ectx, cancelExec := context.WithTimeout(r.Context(), s.cfg.execTimeout())
	res, err := exec(ectx)
	cancelExec()
	if err == nil && r.Context().Err() != nil {
		err = errClientGone
	}
	if err != nil {
		s.release(rec)
		return err
	}
	resp := res.resp
	synced := s.catchUpAsync(context.WithoutCancel(r.Context()))
	confirmed := timed(res.confirm)
	ctx, cancel = s.storeCtx(context.WithoutCancel(r.Context()))
	defer cancel()
	at = t.now()
	err = s.deps.Idempotency.Complete(ctx, rec.KeyID, rec.Key, resp)
	t.mark("idem-complete", at)
	t.add("read-model", <-synced)
	if confirmed != nil {
		t.add("psp-confirm", <-confirmed)
	}
	if err != nil {
		return fmt.Errorf("api: store response: %w", err)
	}
	t.writeHeader(w.Header(), s.deps.Stages)
	writeJSON(w, resp.Status, resp.Body)
	return nil
}

func (s *Server) release(rec IdemRecord) {
	ctx, cancel := s.storeCtx(context.Background())
	defer cancel()
	if err := s.deps.Idempotency.Release(ctx, rec.KeyID, rec.Key); err != nil {
		s.deps.Log.Warn("release idempotency record", "err", err)
	}
}

// execResult is what idempotent's exec produced: the response to store
// and send, and, if not nil, confirm, which idempotent runs alongside its
// own writes and waits for before the response leaves.
type execResult struct {
	resp    StoredResponse
	confirm func()
}

// timed runs f, if not nil, on its own goroutine and sends how long it took
// on the returned channel. It returns nil if f is nil.
func timed(f func()) <-chan time.Duration {
	if f == nil {
		return nil
	}
	done := make(chan time.Duration, 1)
	go func() {
		start := time.Now()
		f()
		done <- time.Since(start)
	}()
	return done
}

// executePayment submits the payment to the PSP, records it, and waits up
// to wait for a terminal status. The payment row is written while the
// payment runs; it is stored before the response is.
func (s *Server) executePayment(ctx context.Context, c caller, rec IdemRecord, req paymentRequest, wait time.Duration,
	t *paymentTiming) (execResult, error) {
	at := t.now()
	if err := s.checkPaymentCap(ctx, c.sandbox.ID); err != nil {
		return execResult{}, err
	}
	at = t.mark("cap", at)
	txn, fresh, err := s.submit(ctx, c, rec, req)
	if err != nil {
		return execResult{}, err
	}
	at = t.mark("submit", at)
	t.setTxn(txn)
	p := Payment{ID: txn, Sandbox: c.sandbox.ID, Payer: req.payer, Payee: req.payee, Amount: req.amount,
		Scenario: req.scenario, CreatedAt: s.deps.Now()}
	var createErr error
	created := timed(func() {
		sctx, cancel := s.storeCtx(ctx)
		createErr = s.deps.Payments.CreatePayment(sctx, p)
		cancel()
	})
	var res execResult
	if fresh {
		res.resp.Body, res.confirm, err = s.awaitTrail(ctx, p, wait)
	} else {
		// The read model is read below, so the payment row must exist.
		t.add("create", <-created)
		created = nil
		if createErr == nil {
			res.resp.Body, err = s.awaitPayment(ctx, c, txn, wait)
		}
	}
	if created != nil {
		t.add("create", <-created)
	}
	if createErr != nil {
		return execResult{}, fmt.Errorf("api: create payment: %w", createErr)
	}
	if err != nil {
		return execResult{}, err
	}
	t.mark("outcome", at)
	res.resp.Status = http.StatusOK
	return res, nil
}

func (s *Server) checkPaymentCap(ctx context.Context, sandbox core.TenantID) error {
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	n, err := s.deps.Payments.CountPayments(ctx, sandbox)
	if err != nil {
		return fmt.Errorf("api: count payments: %w", err)
	}
	if n >= s.cfg.PaymentsPerSandbox {
		return problem(http.StatusTooManyRequests, CodeSandboxLimit,
			"this sandbox has reached its limit of "+strconv.Itoa(s.cfg.PaymentsPerSandbox)+" payments")
	}
	return nil
}

// submit sends ClientPay to the PSP and returns the TxnID it allocated,
// learned from its Pay to the switch or from its reply. fresh reports a
// Pay: the PSP started the payment for this request, so the runtime's
// audit trail holds all of it.
func (s *Server) submit(ctx context.Context, c caller, rec IdemRecord, req paymentRequest) (txn core.TxnID, fresh bool, err error) {
	if err := s.deps.Scenarios.Expect(rec.Hash, req.scenario); err != nil {
		return 0, false, retryLater(http.StatusServiceUnavailable, CodeUnavailable,
			"too many scenario payments are in flight; retry with the same Idempotency-Key", time.Second)
	}
	defer s.deps.Scenarios.Forget(rec.Hash)
	events, stop := s.deps.Correlator.WatchKey(rec.Hash)
	defer stop()
	m := core.Message{ID: core.MsgID(rec.Hash), Kind: core.MsgClientPay, To: core.NodePSP, Key: rec.Hash,
		Fingerprint: core.Fingerprint(binary.BigEndian.Uint64(rec.Fingerprint[:8])), Payer: req.payer,
		Payee: req.payee, Amount: req.amount, Tenant: c.sandbox.ID}
	if err := s.admit(&m); err != nil {
		return 0, false, err
	}
	ctx, cancel := context.WithTimeout(ctx, s.cfg.SubmitTimeout)
	defer cancel()
	select {
	case ev := <-events:
		if ev.Replied && ev.Status == core.StatusRejected {
			return 0, false, problem(http.StatusUnprocessableEntity, CodeIdemMismatch, "this Idempotency-Key was used with a different request body")
		}
		return ev.Txn, !ev.Replied, nil
	case <-ctx.Done():
		return 0, false, retryLater(http.StatusServiceUnavailable, CodeUnavailable, "the PSP did not accept the payment in time; retry with the same Idempotency-Key", time.Second)
	}
}

// waitContext bounds a wait of at most wait within ctx, leaving time for
// one repository call before ctx's deadline.
func (s *Server) waitContext(ctx context.Context, wait time.Duration) (context.Context, context.CancelFunc) {
	if dl, ok := ctx.Deadline(); ok {
		wait = min(wait, time.Until(dl)-s.cfg.StoreTimeout)
	}
	return context.WithTimeout(ctx, wait)
}

// awaitTrail returns the JSON of payment p, which this request started,
// once it is settled (runtime.Trail.Settled) or after wait. Its status and
// transitions come from the runtime's audit trail, which has seen every
// transition of p; the read model receives each observation before the
// trail does, and the caller waits for it to apply them before answering.
//
// The body is final once the switch's terminal commit is durable, one PSP
// commit before the PSP holds the status. If the PSP does not hold it yet,
// awaitTrail also returns confirm, which waits until it does or until the
// same wait ends. The caller stores the response and updates the read
// model while confirm runs, so those writes overlap the PSP's commit
// instead of following it. If the PSP has not learned the status when the
// wait ends, which takes a lost notification and its next poll, the
// response still reports the switch's durable terminal status, the status
// the PSP will report (ADR 0016).
func (s *Server) awaitTrail(ctx context.Context, p Payment, wait time.Duration) (body []byte, confirm func(), err error) {
	wctx, cancel := s.waitContext(ctx, wait)
	tr := s.deps.Trails.AwaitSettled(wctx, p.ID)
	p.Status, p.Transitions = tr.Settled(), tr.Transitions
	body, err = paymentBody(p)
	deadline, _ := wctx.Deadline()
	cancel()
	if err != nil || !p.Status.Terminal() || tr.Status().Terminal() {
		return body, nil, err
	}
	// ctx ends when the caller returns; confirm runs after that.
	return body, func() {
		cctx, cancel := context.WithDeadline(context.WithoutCancel(ctx), deadline)
		defer cancel()
		s.deps.Trails.Await(cctx, p.ID)
	}, nil
}

// awaitPayment returns the payment's JSON from the read model once it is
// settled, or after wait. It wakes on audit trail changes, not on a
// timer. A payment of another sandbox is reported as not found.
func (s *Server) awaitPayment(ctx context.Context, c caller, txn core.TxnID, wait time.Duration) ([]byte, error) {
	s.catchUp(ctx)
	p, err := s.loadPayment(ctx, c, txn)
	if err != nil {
		return nil, err
	}
	if wait > 0 && !p.Status.Terminal() {
		wctx, cancel := s.waitContext(ctx, wait)
		s.deps.Trails.AwaitSettled(wctx, txn)
		cancel()
		s.catchUp(ctx)
		if p, err = s.loadPayment(ctx, c, txn); err != nil {
			return nil, err
		}
	}
	return paymentBody(p)
}

func (s *Server) loadPayment(ctx context.Context, c caller, txn core.TxnID) (Payment, error) {
	ctx, cancel := s.storeCtx(context.WithoutCancel(ctx))
	defer cancel()
	p, err := s.deps.Payments.Payment(ctx, txn)
	if errors.Is(err, ErrNotFound) || (err == nil && p.Sandbox != c.sandbox.ID) {
		return Payment{}, problem(http.StatusNotFound, CodeNotFound, "no such payment")
	}
	if err != nil {
		return Payment{}, fmt.Errorf("api: payment: %w", err)
	}
	return p, nil
}

// getPayment handles GET /v1/payments/{id}.
func (s *Server) getPayment(w http.ResponseWriter, r *http.Request) error {
	c, err := s.authenticate(r)
	if err != nil {
		return err
	}
	txn, ok := ParsePayment(r.PathValue("id"))
	if !ok {
		return problem(http.StatusBadRequest, CodeValidationFailed, "payment id must be txn_ followed by 16 lowercase hex digits")
	}
	wait, err := s.parseWait(r, 0)
	if err != nil {
		return err
	}
	body, err := s.awaitPayment(r.Context(), c, txn, wait)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}
