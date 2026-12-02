// Package runtimetest holds test support for the runtime and the API: a
// manual Timebase and small fake actors. The fakes stand in for the
// internal/core actors in unit tests only. They implement just enough of
// the message flow to exercise the runtime and the API; they are not a
// second implementation of the protocol and make no safety claims.
package runtimetest

import (
	"sort"
	"sync"
	"time"
)

// ManualTime is a runtime.Timebase whose clock moves only when Advance is
// called, so tests never sleep.
type ManualTime struct {
	mu      sync.Mutex
	now     time.Time
	pending []pendingFunc
	armed   chan struct{}
}

type pendingFunc struct {
	at time.Time
	f  func()
}

// NewManualTime returns a clock set to start.
func NewManualTime(start time.Time) *ManualTime {
	return &ManualTime{now: start, armed: make(chan struct{}, 1)}
}

// Now returns the manual time.
func (m *ManualTime) Now() time.Time {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.now
}

// AfterFunc schedules f to run when the clock has advanced by d.
func (m *ManualTime) AfterFunc(d time.Duration, f func()) {
	m.mu.Lock()
	m.pending = append(m.pending, pendingFunc{at: m.now.Add(d), f: f})
	m.mu.Unlock()
	select {
	case m.armed <- struct{}{}:
	default:
	}
}

// Armed is signalled (without blocking, coalescing) whenever AfterFunc is
// called.
func (m *ManualTime) Armed() <-chan struct{} { return m.armed }

// Pending returns the number of functions not yet run.
func (m *ManualTime) Pending() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.pending)
}

// AdvanceToNext moves the clock to the earliest pending function and runs
// every function due by then. It reports false if nothing is pending.
func (m *ManualTime) AdvanceToNext() bool {
	m.mu.Lock()
	if len(m.pending) == 0 {
		m.mu.Unlock()
		return false
	}
	next := m.pending[0].at
	for _, p := range m.pending[1:] {
		if p.at.Before(next) {
			next = p.at
		}
	}
	d := max(next.Sub(m.now), 0)
	m.mu.Unlock()
	m.Advance(d)
	return true
}

// Advance moves the clock forward by d and runs every function that has
// become due, in time order, on the caller's goroutine.
func (m *ManualTime) Advance(d time.Duration) {
	m.mu.Lock()
	m.now = m.now.Add(d)
	sort.SliceStable(m.pending, func(i, j int) bool { return m.pending[i].at.Before(m.pending[j].at) })
	var due []func()
	keep := m.pending[:0]
	for _, p := range m.pending {
		if p.at.After(m.now) {
			keep = append(keep, p)
			continue
		}
		due = append(due, p.f)
	}
	m.pending = keep
	m.mu.Unlock()
	for _, f := range due {
		f()
	}
}
