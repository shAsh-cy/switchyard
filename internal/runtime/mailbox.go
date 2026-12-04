package runtime

import (
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// mailbox is the input queue of one actor: a bounded channel of messages and
// an unbounded list of fired timers. Timers are bounded by the number the
// actor armed, and dropping one could stall a transaction, so they are never
// refused.
type mailbox struct {
	msgs   chan queuedMsg
	signal chan struct{}
	mu     sync.Mutex
	timers []core.Timer
	// gen counts actor incarnations. A timer armed by an earlier
	// incarnation is discarded, because timers do not survive a crash.
	gen uint64
}

func newMailbox(capacity int) *mailbox {
	return &mailbox{msgs: make(chan queuedMsg, capacity), signal: make(chan struct{}, 1)}
}

// queuedMsg is a message in a mailbox with the time it was queued, from
// which stage timings measure how long it waited.
type queuedMsg struct {
	msg core.Message
	at  time.Time
}

// offer queues m, or reports false if the mailbox is full.
func (b *mailbox) offer(m *core.Message) bool {
	select {
	case b.msgs <- queuedMsg{msg: *m, at: time.Now()}:
		return true
	default:
		return false
	}
}

// postTimer queues a fired timer armed by incarnation gen and wakes the
// loop. A timer from an earlier incarnation is discarded and false is
// returned.
func (b *mailbox) postTimer(gen uint64, t core.Timer) bool {
	b.mu.Lock()
	if gen != b.gen {
		b.mu.Unlock()
		return false
	}
	b.timers = append(b.timers, t)
	b.mu.Unlock()
	select {
	case b.signal <- struct{}{}:
	default:
	}
	return true
}

// generation returns the current incarnation.
func (b *mailbox) generation() uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.gen
}

// invalidateTimers starts a new incarnation: queued timers and timers still
// armed by the previous one are discarded. It returns the number of queued
// timers discarded.
func (b *mailbox) invalidateTimers() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.gen++
	n := len(b.timers)
	b.timers = b.timers[:0]
	return n
}

// takeTimers moves up to limit fired timers into dst.
func (b *mailbox) takeTimers(dst []input, limit int) []input {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := min(limit, len(b.timers))
	for _, t := range b.timers[:n] {
		dst = append(dst, input{timer: t, isTimer: true})
	}
	b.timers = append(b.timers[:0], b.timers[n:]...)
	return dst
}

// takeMessages moves up to limit queued messages into dst without blocking.
func (b *mailbox) takeMessages(dst []input, limit int) []input {
	for range limit {
		select {
		case q := <-b.msgs:
			dst = append(dst, input{msg: q.msg, queued: q.at})
		default:
			return dst
		}
	}
	return dst
}

// queued returns the number of queued messages.
func (b *mailbox) queued() int { return len(b.msgs) }

// input is one item of a drain.
type input struct {
	msg     core.Message
	timer   core.Timer
	isTimer bool
	// queued is when a message entered the mailbox (zero for timers).
	queued time.Time
}
