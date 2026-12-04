package runtime

import (
	"sync"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// KeyEvent tells a waiter what the protocol did with a client request.
type KeyEvent struct {
	Txn core.TxnID
	// Fingerprint is the one the message carries: in a Pay and in an
	// answer about an existing record, the record's; in a REJECTED reply
	// or an UNKNOWN status, the request's. Requests with one key and
	// different bodies tell their events apart by it.
	Fingerprint core.Fingerprint
	// Status is set when the PSP replied to the client; it is StatusUnknown
	// when the event is the PSP's Pay to the switch.
	Status core.PaymentStatus
	// Replied reports a ClientReply rather than a Pay.
	Replied bool
}

// waiterBuffer is the capacity of each waiter channel. A waiter needs only
// the first event; later events are dropped if it has not read them.
const waiterBuffer = 4

// Client is the protocol endpoint of node 0, the HTTP API. It is the
// ClientHandler for replies addressed to node 0 and an Interceptor that
// watches Pay messages, so it can tell a waiting request which TxnID the PSP
// allocated for its idempotency key: either from the Pay the PSP sends, or
// from the PSP's ClientReply when the key was already known.
type Client struct {
	mu      sync.Mutex
	keys    map[keyed][]chan KeyEvent
	replies map[core.MsgID][]chan core.Message
}

// keyed identifies the waiters of one client request body: its key and
// fingerprint.
type keyed struct {
	key core.IdemKey
	fp  core.Fingerprint
}

// NewClient returns an empty Client.
func NewClient() *Client {
	return &Client{keys: map[keyed][]chan KeyEvent{}, replies: map[core.MsgID][]chan core.Message{}}
}

// WatchKey returns a channel that receives events for the client request
// with key and fingerprint fp, and a function that stops watching. Events
// that carry another fingerprint, which concern a request with the same
// key and another body, are not sent, so that they cannot fill the
// channel before this request's own event arrives.
func (c *Client) WatchKey(key core.IdemKey, fp core.Fingerprint) (<-chan KeyEvent, func()) {
	ch := make(chan KeyEvent, waiterBuffer)
	k := keyed{key, fp}
	c.mu.Lock()
	c.keys[k] = append(c.keys[k], ch)
	c.mu.Unlock()
	return ch, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.keys[k] = remove(c.keys[k], ch)
		if len(c.keys[k]) == 0 {
			delete(c.keys, k)
		}
	}
}

// WatchReply returns a channel that receives replies to the client request
// with id, and a function that stops watching.
func (c *Client) WatchReply(id core.MsgID) (<-chan core.Message, func()) {
	ch := make(chan core.Message, waiterBuffer)
	c.mu.Lock()
	c.replies[id] = append(c.replies[id], ch)
	c.mu.Unlock()
	return ch, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.replies[id] = remove(c.replies[id], ch)
		if len(c.replies[id]) == 0 {
			delete(c.replies, id)
		}
	}
}

// Intercept implements Interceptor. It passes every message through and
// reports each Pay to the waiters of its key.
func (c *Client) Intercept(m core.Message, out []core.Message) []core.Message {
	if m.Kind == core.MsgPay && m.Key != 0 {
		c.notifyKey(m.Key, KeyEvent{Txn: m.Txn, Fingerprint: m.Fingerprint})
	}
	return append(out, m)
}

// Deliver implements ClientHandler.
func (c *Client) Deliver(m *core.Message) {
	if m.Kind == core.MsgClientReply {
		c.notifyKey(m.Key, KeyEvent{Txn: m.Txn, Fingerprint: m.Fingerprint, Status: m.Status, Replied: true})
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ch := range c.replies[m.ID] {
		select {
		case ch <- *m:
		default:
		}
	}
}

func (c *Client) notifyKey(key core.IdemKey, ev KeyEvent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ch := range c.keys[keyed{key, ev.Fingerprint}] {
		select {
		case ch <- ev:
		default:
		}
	}
}

func remove[T any](list []chan T, ch chan T) []chan T {
	for i, x := range list {
		if x == ch {
			return append(list[:i], list[i+1:]...)
		}
	}
	return list
}
