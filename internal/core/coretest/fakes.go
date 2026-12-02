// Package coretest provides deterministic fakes of the core environment
// interfaces and a small in-memory harness that wires real actors together.
// It is used by tests of the actor packages and of their users; it is not
// used in production or by the simulator.
package coretest

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
)

// Armed is a timer recorded by Clock.
type Armed struct {
	// At is the clock time at which the timer becomes due.
	At    core.Time
	D     core.Duration
	Timer core.Timer
}

// Clock is a manual core.Clock. Now returns T, and Arm records the timer.
type Clock struct {
	Armed []Armed
	T     core.Time
}

// Now implements core.Clock.
func (c *Clock) Now() core.Time { return c.T }

// Arm implements core.Clock by recording the timer.
func (c *Clock) Arm(d core.Duration, t core.Timer) {
	c.Armed = append(c.Armed, Armed{At: c.T.Add(d), D: d, Timer: t})
}

// Take returns the recorded timers and forgets them.
func (c *Clock) Take() []Armed {
	out := c.Armed
	c.Armed = nil
	return out
}

// Network is a core.Network that captures every sent message.
type Network struct {
	Sent []core.Message
}

// Send implements core.Network.
func (n *Network) Send(m *core.Message) { n.Sent = append(n.Sent, *m) }

// Take returns the captured messages and forgets them.
func (n *Network) Take() []core.Message {
	out := n.Sent
	n.Sent = nil
	return out
}

// Observer is a core.Observer that records every event.
type Observer struct {
	Events []core.Event
}

// Observe implements core.Observer.
func (o *Observer) Observe(e *core.Event) { o.Events = append(o.Events, *e) }

// Take returns the recorded events and forgets them.
func (o *Observer) Take() []core.Event {
	out := o.Events
	o.Events = nil
	return out
}

// Rand is a core.Rand that always returns V.
type Rand struct{ V uint64 }

// Uint64 implements core.Rand.
func (r *Rand) Uint64() uint64 { return r.V }

// IDs is a core.IDSource that counts up from Last+1.
type IDs struct{ Last core.TxnID }

// NextTxn implements core.IDSource.
func (s *IDs) NextTxn() core.TxnID {
	s.Last++
	return s.Last
}

// NoAuth is a core.Authenticator that seals nothing and accepts everything.
type NoAuth struct{}

// Seal implements core.Authenticator.
func (NoAuth) Seal(*core.Message) {}

// Verify implements core.Authenticator.
func (NoAuth) Verify(*core.Message) error { return nil }

// DenyAuth is a core.Authenticator that rejects every message.
type DenyAuth struct{}

// Seal implements core.Authenticator.
func (DenyAuth) Seal(*core.Message) {}

// Verify implements core.Authenticator and always returns core.ErrAuth.
func (DenyAuth) Verify(*core.Message) error { return core.ErrAuth }

// CrashMode selects how Store fails its next Update.
type CrashMode uint8

// Crash modes.
const (
	// CrashNone lets updates through.
	CrashNone CrashMode = iota
	// CrashBeforeApply returns core.ErrCrashed without applying the batch.
	CrashBeforeApply
	// CrashAfterApply applies the batch, then returns core.ErrCrashed: the
	// commit is durable but the actor never learns it.
	CrashAfterApply
)

// Store wraps a core.Storage and can fail one Update with core.ErrCrashed.
type Store struct {
	core.Storage
	// Obs receives the staged events of every batch that becomes durable,
	// including one applied under CrashAfterApply. Nil discards them.
	Obs  core.Observer
	next CrashMode
	// Updates counts successful and failed calls to Update.
	Updates int
}

// NewStore wraps inner.
func NewStore(inner core.Storage) *Store { return &Store{Storage: inner} }

// CrashNext makes the next Update fail in mode m.
func (s *Store) CrashNext(m CrashMode) { s.next = m }

// Update implements core.Storage.
func (s *Store) Update(b *core.Batch) error {
	s.Updates++
	mode := s.next
	s.next = CrashNone
	switch mode {
	case CrashNone:
		if err := s.Storage.Update(b); err != nil {
			return err
		}
		s.publish(b)
		return nil
	case CrashBeforeApply:
		return core.ErrCrashed
	case CrashAfterApply:
		if err := s.Storage.Update(b); err != nil {
			return err
		}
		s.publish(b)
		return core.ErrCrashed
	}
	return core.ErrCrashed
}

func (s *Store) publish(b *core.Batch) {
	if s.Obs != nil {
		b.Publish(s.Obs)
	}
}

// Rig is one actor's environment built from fakes, for unit tests that drive
// a single actor directly.
type Rig struct {
	Env   core.Env
	Clock *Clock
	Net   *Network
	Obs   *Observer
	Store *Store
	IDs   *IDs
	Rand  *Rand
}

// NewRig returns an environment for node with banks banks, default timeouts,
// fresh in-memory storage, no authentication, and Rand returning zero.
func NewRig(node core.NodeID, banks int) *Rig {
	r := &Rig{
		Clock: &Clock{},
		Net:   &Network{},
		Obs:   &Observer{},
		Store: NewStore(memstore.New()),
		IDs:   &IDs{},
		Rand:  &Rand{},
	}
	r.Store.Obs = r.Obs
	r.Env = core.Env{
		Node:     node,
		Clock:    r.Clock,
		Rand:     r.Rand,
		Net:      r.Net,
		Store:    r.Store,
		Observer: r.Obs,
		IDs:      r.IDs,
		Auth:     NoAuth{},
		Config:   core.DefaultConfig(),
		Banks:    banks,
	}
	return r
}

// Reset forgets every captured message, event, and armed timer.
func (r *Rig) Reset() {
	r.Net.Take()
	r.Obs.Take()
	r.Clock.Take()
}
