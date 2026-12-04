package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// itemKind is the kind of a scheduled simulator event.
type itemKind uint8

// Scheduled event kinds.
const (
	itemNone itemKind = iota
	itemDeliver
	itemTimer
	itemCrash
	itemRestart
	itemPartition
	itemHeal
	itemClockJump
	itemWorkload
	itemClientRetry
	itemPhase
	itemLateWrite
	// itemDrain commits the group of inputs waiting at a node.
	itemDrain
)

// item is one scheduled event. It is a value type: the queue stores items
// inline, and a delivery carries its message inline, so scheduling does not
// allocate once the queue has grown to its working size.
type item struct {
	at    core.Time // global virtual time
	order uint64    // tie-break: scheduling order
	cause uint64    // Seq of the causal parent event
	aux   int64     // kind-specific: timer local target, jump amount, link sequence
	aux2  int64     // kind-specific: partition duration, client request index
	msg   core.Message
	timer core.Timer
	epoch uint32
	kind  itemKind
	node  core.NodeID
	peer  core.NodeID
	flags uint8
}

// pending reports whether it can still make a protocol node act: a message
// to a protocol node, a timer, a client retry, a restart, a late write, or
// a group's commit. Stale timers and
// retries of answered requests count too; they leave the queue when due.
func (a *item) pending() bool {
	switch a.kind {
	case itemDeliver:
		return a.node != core.NodeClient
	case itemTimer, itemClientRetry, itemRestart, itemLateWrite, itemDrain:
		return true
	case itemNone, itemCrash, itemPartition, itemHeal, itemClockJump, itemWorkload, itemPhase:
	}
	return false
}

// count adds d to the counters that it belongs to.
func (q *queue) count(it *item, d int) {
	if !it.pending() {
		return
	}
	q.pending += d
	if it.kind == itemDeliver {
		q.toNodes += d
	}
}

// before orders items by (time, scheduling order), a total order.
func (a *item) before(b *item) bool {
	if a.at != b.at {
		return a.at < b.at
	}
	return a.order < b.order
}

// queue is a binary min-heap of items. It does not use container/heap,
// which would box every item in an interface value.
type queue struct {
	items []item
	next  uint64
	// pending counts queued items that can still make a protocol node act
	// (see item.pending), and toNodes the deliveries among them.
	pending int
	toNodes int
}

// newQueue returns a queue with room for capacity items.
func newQueue(capacity int) queue {
	return queue{items: make([]item, 0, capacity)}
}

// Len returns the number of pending items.
func (q *queue) Len() int { return len(q.items) }

// push schedules it, assigning its scheduling order.
func (q *queue) push(it *item) {
	q.next++
	it.order = q.next
	q.count(it, 1)
	q.items = append(q.items, *it)
	q.up(len(q.items) - 1)
}

// pop removes the earliest item into dst. It reports false when empty.
func (q *queue) pop(dst *item) bool {
	n := len(q.items) - 1
	if n < 0 {
		return false
	}
	*dst = q.items[0]
	q.count(dst, -1)
	q.items[0] = q.items[n]
	q.items = q.items[:n]
	if n > 0 {
		q.down(0)
	}
	return true
}

// peekTime returns the time of the earliest item. It reports false when
// empty.
func (q *queue) peekTime() (core.Time, bool) {
	if len(q.items) == 0 {
		return 0, false
	}
	return q.items[0].at, true
}

// fix restores the heap order after arbitrary changes to item times.
func (q *queue) fix() {
	for i := len(q.items)/2 - 1; i >= 0; i-- {
		q.down(i)
	}
}

func (q *queue) up(i int) {
	h := q.items
	for i > 0 {
		p := (i - 1) / 2
		if !h[i].before(&h[p]) {
			return
		}
		h[i], h[p] = h[p], h[i]
		i = p
	}
}

func (q *queue) down(i int) {
	h := q.items
	n := len(h)
	for {
		c := 2*i + 1
		if c >= n {
			return
		}
		if r := c + 1; r < n && h[r].before(&h[c]) {
			c = r
		}
		if !h[c].before(&h[i]) {
			return
		}
		h[i], h[c] = h[c], h[i]
		i = c
	}
}
