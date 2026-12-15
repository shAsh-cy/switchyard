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

// paymentRequest is a validated payment request and the PSP's key for
// its Idempotency-Key.
type paymentRequest struct {
	payer, payee core.AccountID
	amount       core.Paise
	scenario     runtime.Scenario
	key          core.IdemKey
}

// fingerprint is the first 64 bits of the SHA-256 of the canonical form of
// the request, which the PSP keeps in its record for the key. The
// canonical form names every field, the default scenario included, so two
// bodies that mean the same payment have the same fingerprint.
func (p paymentRequest) fingerprint() core.Fingerprint {
	var buf [fingerprintSize]byte
	canon := append(buf[:0], "payer="...)
	canon = appendID(canon, prefixAccount, uint64(p.payer))
	canon = append(canon, "\npayee="...)
	canon = appendID(canon, prefixAccount, uint64(p.payee))
	canon = append(canon, "\namount="...)
	canon = strconv.AppendInt(canon, int64(p.amount), 10)
	canon = append(canon, "\nscenario="...)
	canon = append(canon, p.scenario.String()...)
	canon = append(canon, '\n')
	sum := sha256.Sum256(canon)
	return core.Fingerprint(binary.BigEndian.Uint64(sum[:8]))
}

// fingerprintSize holds the canonical form of any request.
const fingerprintSize = 128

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
//
// The API keeps no idempotency state (ADR 0019). Every request, repeats
// included, sends ClientPay to the PSP, whose record per key decides: a
// key it does not know starts a payment, the same key and body answer
// with that payment, another body is refused. Concurrent requests with one
// key therefore wait on the same transaction and answer the same payment.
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
	req.key = s.secrets.idemHash(c.key.ID, idemKey)
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.execTimeout())
	res, err := s.executePayment(ctx, c, req, wait, t)
	cancel()
	if err != nil {
		return err
	}
	return s.respond(w, res, t)
}

// authorize checks that both accounts belong to the caller's sandbox, with
// at most one repository call. The banks check again through the
// message's tenant.
func (s *Server) authorize(ctx context.Context, c caller, payer, payee core.AccountID) error {
	ids := [2]core.AccountID{payer, payee}
	var accts [2]Account
	var found [2]bool
	if err := s.accountsOf(ctx, ids[:], accts[:], found[:]); err != nil {
		return err
	}
	for i, id := range ids {
		if !found[i] || accts[i].Sandbox != c.sandbox.ID {
			return problem(http.StatusForbidden, CodeForbidden, FormatAccount(id)+" is not an account of this sandbox")
		}
	}
	return nil
}

// respond sends the payment's body. executePayment has waited until the
// read model holds everything the body reports, so a later read agrees
// with it; respond first runs the result's confirm, if any, on the
// request's goroutine: it waits for a commit that has been running since
// the body was built, so nothing would overlap it.
func (s *Server) respond(w http.ResponseWriter, res execResult, t *paymentTiming) error {
	if res.confirm != nil {
		at := t.now()
		res.confirm()
		t.mark("psp-confirm", at)
	}
	if res.replayed {
		// The payment's stages belong to the request that started it.
		w.Header().Set("Idempotent-Replayed", "true")
	} else {
		t.writeHeader(w.Header(), s.deps.Stages)
	}
	writeJSON(w, http.StatusOK, res.body)
	return nil
}

// execResult is what executePayment produced: the response body, whether
// the PSP answered from a record it already held, and, if not nil,
// confirm, which respond waits for before the response leaves.
type execResult struct {
	body     []byte
	replayed bool
	confirm  func()
}

// executePayment checks the sandbox's cap, submits the payment to the PSP,
// stores its row, and waits up to wait for a terminal status. The
// row is queued with the Projector, so it rides the read model's write of
// the payment's first observations, and the request waits for that write
// once, with the read model's catch-up. A repeat stores it too: the
// request that started the payment may have ended, or its process
// crashed, before storing it; the first row wins.
func (s *Server) executePayment(ctx context.Context, c caller, req paymentRequest, wait time.Duration,
	t *paymentTiming) (execResult, error) {
	at := t.now()
	if err := s.checkPaymentCap(ctx, c.sandbox.ID, req); err != nil {
		return execResult{}, err
	}
	at = t.mark("cap", at)
	txn, fresh, err := s.submit(ctx, c, req)
	if err != nil {
		return execResult{}, err
	}
	at = t.mark("submit", at)
	t.setTxn(txn)
	p := &Payment{ID: txn, Sandbox: c.sandbox.ID, Payer: req.payer, Payee: req.payee, Amount: req.amount,
		Scenario: req.scenario, CreatedAt: s.deps.Now()}
	stored := make(chan error, 1)
	s.deps.Projection.Store(p, stored)
	res := execResult{replayed: !fresh}
	if fresh {
		if res.body, res.confirm, err = s.awaitTrail(ctx, *p, wait); err != nil {
			return execResult{}, err
		}
		at = t.mark("outcome", at)
	}
	// The read model then holds what the body reports and the row; a
	// repeat reads its body from the read model, which needs the row.
	// It runs past ctx, like the waits after the execution it replaces.
	s.catchUp(context.WithoutCancel(ctx))
	if err := s.awaitStored(ctx, stored); err != nil {
		return execResult{}, fmt.Errorf("api: create payment: %w", err)
	}
	t.mark("read-model", at)
	if !fresh {
		if res.body, err = s.awaitPayment(ctx, c, txn, wait); err != nil {
			return execResult{}, err
		}
	}
	return res, nil
}

// awaitStored returns the result of the write of a payment row queued with
// done, waiting at most StoreTimeout after the read model's catch-up.
func (s *Server) awaitStored(ctx context.Context, done <-chan error) error {
	ctx, cancel := s.storeCtx(context.WithoutCancel(ctx))
	defer cancel()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return fmt.Errorf("api: store payment: %w", ctx.Err())
	}
}

// checkPaymentCap refuses a new payment once the sandbox holds its cap of
// payments. Only a key the PSP does not know is refused: a repeat of an
// existing payment is answered even at the cap. The PSP is asked only when
// the sandbox is at its cap.
func (s *Server) checkPaymentCap(ctx context.Context, sandbox core.TenantID, req paymentRequest) error {
	sctx, cancel := s.storeCtx(ctx)
	n, err := s.deps.Payments.CountPayments(sctx, sandbox)
	cancel()
	if err != nil {
		return fmt.Errorf("api: count payments: %w", err)
	}
	if n < s.cfg.PaymentsPerSandbox {
		return nil
	}
	known, err := s.knownKey(ctx, req)
	if err != nil || known {
		return err
	}
	return problem(http.StatusTooManyRequests, CodeSandboxLimit,
		"this sandbox has reached its limit of "+strconv.Itoa(s.cfg.PaymentsPerSandbox)+" payments")
}

// knownKey asks the PSP with ClientStatus whether it holds a record for
// the request's key. The PSP answers every client request about a key
// with the message ID the API gives all of them, so any reply with that
// ID that shows a transaction or a refusal answers yes, whichever request
// it answers; an UNKNOWN reply, which only ClientStatus gets, answers no.
func (s *Server) knownKey(ctx context.Context, req paymentRequest) (bool, error) {
	id := core.MsgID(req.key)
	replies, stop := s.deps.Correlator.WatchReply(id)
	defer stop()
	m := core.Message{ID: id, Kind: core.MsgClientStatus, To: core.NodePSP, Key: req.key, Fingerprint: req.fingerprint()}
	if err := s.admit(&m); err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, s.cfg.SubmitTimeout)
	defer cancel()
	for {
		select {
		case r := <-replies:
			if r.Kind != core.MsgClientReply || r.Key != req.key {
				continue
			}
			if r.Txn != 0 || r.Status == core.StatusRejected {
				return true, nil
			}
			if r.Status == core.StatusUnknown {
				return false, nil
			}
		case <-ctx.Done():
			return false, errNotAccepted
		}
	}
}

// errNotAccepted answers a request the PSP did not answer in time. The
// request may still be applied; a retry with the same key finds out.
var errNotAccepted = retryLater(http.StatusServiceUnavailable, CodeUnavailable,
	"the PSP did not accept the payment in time; retry with the same Idempotency-Key", time.Second)

// submit sends ClientPay to the PSP and returns the TxnID it allocated,
// learned from its Pay to the switch or from its reply. fresh reports a
// Pay: the PSP started the payment for this request, or for a concurrent
// request with the same key and body, so the runtime's audit trail holds
// all of it.
//
// The request watches only events that carry its fingerprint, so a
// concurrent request with the same key and another body neither answers
// with this payment nor makes this one fail. An UNKNOWN status, the answer
// to a ClientStatus, says nothing about this request.
func (s *Server) submit(ctx context.Context, c caller, req paymentRequest) (txn core.TxnID, fresh bool, err error) {
	fp := req.fingerprint()
	if err := s.deps.Scenarios.Expect(req.key, fp, req.scenario); err != nil {
		return 0, false, retryLater(http.StatusServiceUnavailable, CodeUnavailable,
			"too many scenario payments are in flight; retry with the same Idempotency-Key", time.Second)
	}
	defer s.deps.Scenarios.Forget(req.key, fp)
	events, stop := s.deps.Correlator.WatchKey(req.key, fp)
	defer stop()
	m := core.Message{ID: core.MsgID(req.key), Kind: core.MsgClientPay, To: core.NodePSP, Key: req.key,
		Fingerprint: fp, Payer: req.payer, Payee: req.payee, Amount: req.amount, Tenant: c.sandbox.ID}
	if err := s.admit(&m); err != nil {
		return 0, false, err
	}
	ctx, cancel := context.WithTimeout(ctx, s.cfg.SubmitTimeout)
	defer cancel()
	for {
		select {
		case ev := <-events:
			if ev.Status == core.StatusRejected {
				return 0, false, problem(http.StatusUnprocessableEntity, CodeIdemMismatch,
					"this Idempotency-Key was used with a different request body")
			}
			if ev.Txn != 0 {
				return ev.Txn, !ev.Replied, nil
			}
		case <-ctx.Done():
			return 0, false, errNotAccepted
		}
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
// The body is final once the switch's commit that decides the outcome is
// durable (CREDIT_POSTED for a completed payment), one PSP
// commit before the PSP holds the status. If the PSP does not hold it yet,
// awaitTrail also returns confirm, which waits until it does or until the
// same wait ends. The read model's write runs while the PSP commits, and
// the caller waits for one and then the other, so the two overlap instead
// of following each other. If the PSP has not learned the status when the
// wait ends, which takes a lost notification and its next poll, the
// response still reports the switch's durably decided status, the status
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
