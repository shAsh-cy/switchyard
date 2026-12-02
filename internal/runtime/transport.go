package runtime

import (
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Transport errors.
var (
	// ErrOverloaded reports a client request refused because the receiver's
	// mailbox is at its admission limit. The API answers 429.
	ErrOverloaded = errors.New("runtime: receiver overloaded")
	// ErrNoRoute reports a message addressed to a node that does not exist.
	ErrNoRoute = errors.New("runtime: no such node")
)

// Interceptor sees every message in transit before it is sealed and
// delivered. It appends to out the messages to deliver now: m itself,
// a modified copy, nothing (a drop or a hold), or m followed by messages
// it held earlier. Scenario payees are Interceptors. Implementations must be
// safe for concurrent use.
type Interceptor interface {
	Intercept(m core.Message, out []core.Message) []core.Message
}

// ClientHandler receives messages addressed to the client node (node 0).
// Deliver is called on the sender's goroutine and must not block.
type ClientHandler interface {
	Deliver(m *core.Message)
}

// Transport delivers messages between the actors of one process. Each
// message passes the interceptors, is sealed for its link, and is queued in
// the receiver's mailbox, or handed to the ClientHandler for node 0. The
// receiver verifies the tag before the actor sees the message.
type Transport struct {
	auth       core.Authenticator
	chain      []Interceptor
	boxes      [core.MaxNodes]*mailbox
	client     ClientHandler
	admitLimit int
	log        *slog.Logger
	dropped    atomic.Uint64
	// queued counts inputs sitting in mailboxes or in a drain that has not
	// yet committed (see Runtime.Quiet).
	queued *atomic.Int64
}

// Dropped returns the number of messages dropped because a mailbox was full,
// the receiver did not exist, or authentication failed.
func (t *Transport) Dropped() uint64 { return t.dropped.Load() }

// Admit sends a client request from node 0 if the receiver's mailbox is
// below the admission limit, and returns ErrOverloaded otherwise.
func (t *Transport) Admit(m *core.Message) error {
	if int(m.To) >= core.MaxNodes || t.boxes[m.To] == nil {
		return fmt.Errorf("%w: %d", ErrNoRoute, m.To)
	}
	if t.boxes[m.To].queued() >= t.admitLimit {
		return ErrOverloaded
	}
	m.From = core.NodeClient
	t.send(m)
	return nil
}

// send routes m through the interceptors and delivers what they return.
func (t *Transport) send(m *core.Message) {
	batch := []core.Message{*m}
	for _, ic := range t.chain {
		var next []core.Message
		for _, x := range batch {
			next = ic.Intercept(x, next)
		}
		batch = next
	}
	for i := range batch {
		t.auth.Seal(&batch[i])
		t.deliver(&batch[i])
	}
}

func (t *Transport) deliver(m *core.Message) {
	if m.To == core.NodeClient {
		if err := t.auth.Verify(m); err != nil {
			t.drop(m, "unauthenticated")
			return
		}
		if t.client != nil {
			t.client.Deliver(m)
		}
		return
	}
	if int(m.To) >= core.MaxNodes || t.boxes[m.To] == nil {
		t.drop(m, "no route")
		return
	}
	t.queued.Add(1)
	if !t.boxes[m.To].offer(m) {
		t.queued.Add(-1)
		t.drop(m, "mailbox full")
	}
}

func (t *Transport) drop(m *core.Message, why string) {
	t.dropped.Add(1)
	t.log.Debug("message dropped", "reason", why, "kind", m.Kind.String(),
		"from", m.From.String(), "to", m.To.String(), "txn", uint64(m.Txn))
}
