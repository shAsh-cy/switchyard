package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// Client pacing. The server's default limits are 10 requests per second
// per API key (burst 20) and 20 per second per address (burst 40). Every
// identity sends at most one request per identityInterval, below both.
const (
	identityInterval = 125 * time.Millisecond
	// requestTimeout bounds every request except the storm's short
	// attempts. It exceeds the API's longest wait (10 s) plus its submit
	// and store timeouts.
	requestTimeout = 30 * time.Second
	// sandboxPaymentCap is the server's default payments per sandbox.
	sandboxPaymentCap = 1000
	// maxResponseBytes bounds a response body the client reads.
	maxResponseBytes = 1 << 20
	idleConns        = 4
)

// Loopback address blocks: 127.<block>.<hi>.<lo>. Each measurement uses its
// own block, so no address carries rate-limit state from another.
const (
	loopbackOctet   byte = 127
	blockLoad       byte = 1
	blockStormFresh byte = 2
	blockStormReuse byte = 3
	blockRoundTrips byte = 4
	hostsPerOctet        = 250
	maxIdentities        = hostsPerOctet * hostsPerOctet
)

// loopbackIP returns the i-th address of block.
func loopbackIP(block byte, i int) net.IP {
	return net.IPv4(loopbackOctet, block, byte(i/hostsPerOctet), byte(i%hostsPerOctet+1))
}

// identity is one client: its own loopback source address, connections,
// and sandbox.
type identity struct {
	ip       net.IP
	http     *http.Client
	base     string
	key      string
	accounts []string
	// lastPayment is the ID of the identity's last created payment.
	lastPayment string
	next        time.Time // earliest time of its next request
	uses        int       // payments created in its sandbox
}

// newIdentity creates a sandbox from ip.
func newIdentity(ctx context.Context, base string, ip net.IP) (*identity, error) {
	d := &net.Dialer{LocalAddr: &net.TCPAddr{IP: ip}}
	tr := &http.Transport{DialContext: d.DialContext, MaxIdleConnsPerHost: idleConns}
	id := &identity{ip: ip, http: &http.Client{Transport: tr}, base: base}
	status, body, err := id.do(ctx, http.MethodPost, "/v1/sandboxes", nil, nil, requestTimeout)
	if err != nil {
		return nil, fmt.Errorf("create sandbox from %s: %w", ip, err)
	}
	if status != http.StatusCreated {
		return nil, fmt.Errorf("create sandbox from %s: HTTP %d %s", ip, status, body)
	}
	var sb struct {
		APIKey   string `json:"api_key"`
		Accounts []struct {
			ID string `json:"id"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(body, &sb); err != nil {
		return nil, fmt.Errorf("create sandbox from %s: %w", ip, err)
	}
	id.key = sb.APIKey
	for _, a := range sb.Accounts {
		id.accounts = append(id.accounts, a.ID)
	}
	if len(id.accounts) < 2 {
		return nil, fmt.Errorf("create sandbox from %s: %d accounts", ip, len(id.accounts))
	}
	id.next = time.Now().Add(identityInterval)
	return id, nil
}

// sandboxCreators is how many sandboxes newIdentities creates at once.
const sandboxCreators = 8

// newIdentities creates n identities in block.
func newIdentities(ctx context.Context, base string, block byte, n int) ([]*identity, error) {
	ids := make([]*identity, n)
	errs := make([]error, n)
	next := make(chan int, n)
	for i := range n {
		next <- i
	}
	close(next)
	var wg sync.WaitGroup
	for range min(sandboxCreators, n) {
		wg.Go(func() {
			for i := range next {
				ids[i], errs[i] = newIdentity(ctx, base, loopbackIP(block, i))
			}
		})
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	return ids, nil
}

// do sends one request with the identity's API key, if it has one, and
// returns the status and body.
func (id *identity) do(ctx context.Context, method, path string, body []byte, h map[string]string,
	timeout time.Duration) (int, []byte, error) {
	r, err := id.send(ctx, method, path, body, h, timeout)
	return r.status, r.body, err
}

// response is what the client reads of a response.
type response struct {
	status int
	body   []byte
	// retryAfter is the Retry-After header, or 0.
	retryAfter time.Duration
	// timing is the Server-Timing header.
	timing string
}

// send is do, returning the Retry-After header as well.
func (id *identity) send(ctx context.Context, method, path string, body []byte, h map[string]string,
	timeout time.Duration) (response, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, id.base+path, bytes.NewReader(body))
	if err != nil {
		return response{}, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if id.key != "" {
		req.Header.Set("Authorization", "Bearer "+id.key)
	}
	for k, v := range h {
		req.Header.Set(k, v)
	}
	resp, err := id.http.Do(req)
	if err != nil {
		return response{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	r := response{status: resp.StatusCode, timing: resp.Header.Get("Server-Timing")}
	if secs, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && secs > 0 {
		r.retryAfter = time.Duration(secs) * time.Second
	}
	r.body, err = io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	return r, err
}

// payment is the part of a payment response the client reads.
type payment struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

func (p payment) terminal() bool {
	return p.Status == "COMPLETED" || p.Status == "FAILED" || p.Status == "REVERSED"
}

// paymentBody is a payment request with scenario none.
func paymentBody(payer, payee string, amount int64) []byte {
	b, _ := json.Marshal(map[string]any{"payer": payer, "payee": payee, "amount": amount, "scenario": "none"})
	return b
}

// pay creates a payment with idempotency key idem, waiting up to 10 s for
// its outcome, and returns the outcome: the payment status for a 200, or
// a description of the failure. It also returns the response's
// Server-Timing header.
func (id *identity) pay(ctx context.Context, idem string, body []byte) (string, string) {
	id.uses++
	r, err := id.send(ctx, http.MethodPost, "/v1/payments?wait=10", body,
		map[string]string{"Idempotency-Key": idem}, requestTimeout)
	var p payment
	if err == nil && r.status == http.StatusOK && json.Unmarshal(r.body, &p) == nil {
		id.lastPayment = p.ID
	}
	return describe(r.status, r.body, err), r.timing
}

// describe summarises a payment response.
func describe(status int, body []byte, err error) string {
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return "client timeout"
		}
		return "transport error"
	}
	if status != http.StatusOK {
		var p struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(body, &p)
		return fmt.Sprintf("HTTP %d %s", status, p.Code)
	}
	var p payment
	if err := json.Unmarshal(body, &p); err != nil {
		return "undecodable response"
	}
	return p.Status
}

// identityPool hands out identities in turn, each no sooner than
// identityInterval after its previous request, and retires those whose
// sandbox is close to its payment cap.
type identityPool struct {
	free  chan *identity
	waits atomic.Int64
}

func newIdentityPool(ids []*identity) *identityPool {
	p := &identityPool{free: make(chan *identity, len(ids))}
	for _, id := range ids {
		p.free <- id
	}
	return p
}

var errNoIdentity = errors.New("no identity left: every sandbox reached its payment cap")

// take returns the next identity once it may send.
func (p *identityPool) take(ctx context.Context) (*identity, error) {
	var id *identity
	select {
	case id = <-p.free:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(requestTimeout):
		return nil, errNoIdentity
	}
	if d := time.Until(id.next); d > 0 {
		p.waits.Add(1)
		time.Sleep(d)
	}
	return id, nil
}

// put returns id after a request that started at start.
func (p *identityPool) put(id *identity, start time.Time) {
	id.next = start.Add(identityInterval)
	if id.uses < sandboxPaymentCap-1 {
		p.free <- id
	}
}
