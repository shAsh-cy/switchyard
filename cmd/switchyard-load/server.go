package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"time"
)

// Server process timings.
const (
	readyTimeout = 60 * time.Second
	readyPoll    = 50 * time.Millisecond
	stopTimeout  = 30 * time.Second
	// secretBytes is the size of the pepper and link key generated for
	// each server process.
	secretBytes = 32
)

// serverProc is a running switchyard-server.
type serverProc struct {
	cmd  *exec.Cmd
	base string
	done chan struct{} // closed when the process has exited
	err  error         // the exit error, once done is closed
}

// startServer starts bin serve on a free loopback port against dbURL, with
// fresh secrets, and waits until it reports ready. Every server setting
// that changes what is measured is set here, blank if it must be off, so a
// value in the caller's environment does not leak into the measurement:
// os/exec keeps the last value of a repeated variable.
func startServer(ctx context.Context, bin, dbURL string, logw io.Writer) (*serverProc, error) {
	addr, err := freeAddr()
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(bin, "serve") //nolint:gosec // running the server binary the user named is the purpose of -server
	cmd.Env = append(os.Environ(),
		"SWITCHYARD_DATABASE_URL="+dbURL,
		"SWITCHYARD_KEY_PEPPER="+randomHex(),
		"SWITCHYARD_LINK_KEY="+randomHex(),
		"SWITCHYARD_ADDR="+addr,
		"SWITCHYARD_WEB_ORIGIN=",
		"SWITCHYARD_STAGE_TIMING=1",
		"SWITCHYARD_MIGRATE_DATABASE_URL=",
		"SWITCHYARD_RETENTION=",
		"SWITCHYARD_TRUSTED_PROXY_HOPS=",
	)
	cmd.Stdout, cmd.Stderr = logw, logw
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", bin, err)
	}
	p := &serverProc{cmd: cmd, base: "http://" + addr, done: make(chan struct{})}
	go func() {
		p.err = cmd.Wait()
		close(p.done)
	}()
	if err := p.awaitReady(ctx); err != nil {
		p.stop()
		return nil, err
	}
	return p, nil
}

// awaitReady polls /readyz until it answers 200.
func (p *serverProc) awaitReady(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, readyTimeout)
	defer cancel()
	client := &http.Client{Timeout: readyPoll * 10}
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.base+"/readyz", nil)
		if err != nil {
			return err
		}
		if resp, err := client.Do(req); err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		select {
		case <-p.done:
			return fmt.Errorf("%w before it was ready: %w", errServerExited, p.err)
		case <-ctx.Done():
			return fmt.Errorf("server not ready: %w", ctx.Err())
		case <-time.After(readyPoll):
		}
	}
}

var errServerExited = errors.New("server exited")

// stop asks the server to shut down and kills it if it does not.
func (p *serverProc) stop() {
	_ = p.cmd.Process.Signal(os.Interrupt)
	select {
	case <-p.done:
	case <-time.After(stopTimeout):
		_ = p.cmd.Process.Kill()
		<-p.done
	}
}

// freeAddr returns a loopback address with a port that was free a moment
// ago.
func freeAddr() (string, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	addr := ln.Addr().String()
	return addr, ln.Close()
}

func randomHex() string {
	b := make([]byte, secretBytes)
	_, _ = rand.Read(b) // never fails (Go 1.24+)
	return hex.EncodeToString(b)
}
