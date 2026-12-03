package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"sync"
	"sync/atomic"
	"time"
)

// proxyBuffer is the copy buffer of each direction of a proxied connection.
const proxyBuffer = 32 << 10

// roundTripProxy forwards TCP connections to a database and counts round
// trips: on each connection, data from the client that follows data from
// the server, or is the first data, starts a new round trip. A pipelined
// batch is one round trip; so is each statement of a transaction sent
// one at a time.
type roundTripProxy struct {
	ln      net.Listener
	dial    func() (net.Conn, error) // connects to the database
	flights atomic.Int64
	wg      sync.WaitGroup
	mu      sync.Mutex
	conns   []net.Conn
}

// startProxy listens on a free loopback port and forwards to target.
func startProxy(target string) (*roundTripProxy, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	p := &roundTripProxy{ln: ln, dial: func() (net.Conn, error) { return net.Dial("tcp", target) }}
	p.wg.Go(p.accept)
	return p, nil
}

// addr is the address clients connect to.
func (p *roundTripProxy) addr() string { return p.ln.Addr().String() }

// count is the number of round trips so far.
func (p *roundTripProxy) count() int64 { return p.flights.Load() }

// close stops accepting, closes every connection, and waits.
func (p *roundTripProxy) close() {
	_ = p.ln.Close()
	p.mu.Lock()
	for _, c := range p.conns {
		_ = c.Close()
	}
	p.mu.Unlock()
	p.wg.Wait()
}

func (p *roundTripProxy) accept() {
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		p.wg.Go(func() { p.forward(c) })
	}
}

func (p *roundTripProxy) track(c net.Conn) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.conns = append(p.conns, c)
}

// forward relays one client connection to a new connection to the
// database. When either side ends, both connections close: a database
// session does not outlive its client.
func (p *roundTripProxy) forward(client net.Conn) {
	server, err := p.dial()
	if err != nil {
		_ = client.Close()
		return
	}
	p.track(client)
	p.track(server)
	closeBoth := func() {
		_ = client.Close()
		_ = server.Close()
	}
	var awaitingRequest atomic.Bool // the server spoke last, or nothing was sent yet
	awaitingRequest.Store(true)
	var wg sync.WaitGroup
	wg.Go(func() {
		relay(server, client, func() { awaitingRequest.Store(true) })
		closeBoth()
	})
	relay(client, server, func() {
		if awaitingRequest.Swap(false) {
			p.flights.Add(1)
		}
	})
	closeBoth()
	wg.Wait()
}

// relay copies from src to dst until either fails, calling seen before
// forwarding each read.
func relay(src, dst net.Conn, seen func()) {
	buf := make([]byte, proxyBuffer)
	for {
		n, err := src.Read(buf)
		if n > 0 {
			seen()
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// databaseHost returns the host and port that dbURL names.
func databaseHost(dbURL string) (string, error) {
	u, err := url.Parse(dbURL)
	if err != nil {
		return "", fmt.Errorf("database URL: %w", err)
	}
	if u.Hostname() == "" {
		return "", errors.New("database URL: a TCP host is required to count round trips")
	}
	if u.Port() == "" {
		return net.JoinHostPort(u.Hostname(), "5432"), nil
	}
	return u.Host, nil
}

// withHost returns dbURL with its host and port replaced by addr.
func withHost(dbURL, addr string) (string, error) {
	u, err := url.Parse(dbURL)
	if err != nil {
		return "", fmt.Errorf("database URL: %w", err)
	}
	u.Host = addr
	return u.String(), nil
}

// Quiet detection: the database traffic is quiet once the count has not
// changed for quietPeriod.
const (
	quietPeriod  = time.Second
	quietPoll    = 100 * time.Millisecond
	quietTimeout = 60 * time.Second
)

// awaitQuiet waits until no round trip has started for quietPeriod.
func (p *roundTripProxy) awaitQuiet(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, quietTimeout)
	defer cancel()
	last, since := p.count(), time.Now()
	for time.Since(since) < quietPeriod {
		select {
		case <-ctx.Done():
			return fmt.Errorf("database traffic never went quiet: %w", ctx.Err())
		case <-time.After(quietPoll):
		}
		if n := p.count(); n != last {
			last, since = n, time.Now()
		}
	}
	return nil
}
