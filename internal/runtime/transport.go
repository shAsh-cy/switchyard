package runtime

import (
	"errors"
	"fmt"
	"log/slog"
	"sync"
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
	// scratch holds *sendScratch values for send.
	scratch sync.Pool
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

// sendScratch holds the messages of one send between interceptors.
type sendScratch struct {
	cur, next []core.Message
}

// send routes m through the interceptors and delivers what they return.
// Sends run on many goroutines at once, so each takes its scratch space
// from a pool rather than allocating it.
func (t *Transport) send(m *core.Message) {
	sc, _ := t.scratch.Get().(*sendScratch)
	if sc == nil {
		sc = &sendScratch{}
	}
	sc.cur = append(sc.cur[:0], *m)
	for _, ic := range t.chain {
		sc.next = sc.next[:0]
		for i := range sc.cur {
			sc.next = ic.Intercept(sc.cur[i], sc.next)
		}
		sc.cur, sc.next = sc.next, sc.cur
	}
	for i := range sc.cur {
		t.auth.Seal(&sc.cur[i])
		t.deliver(&sc.cur[i])
	}
	t.scratch.Put(sc)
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
