package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestQueueOrdersByTimeThenSchedulingOrder(t *testing.T) {
	q := newQueue(4)
	r := NewRand(9)
	const n = 5000
	for i := range n {
		it := item{at: core.Time(r.Below(50)), aux: int64(i)}
		q.push(&it)
	}
	var prev item
	var got item
	for i := range n {
		if !q.pop(&got) {
			t.Fatalf("queue empty after %d pops", i)
		}
		if i > 0 && got.before(&prev) {
			t.Fatalf("pop %d (%d,%d) before previous (%d,%d)", i, got.at, got.order, prev.at, prev.order)
		}
		if i > 0 && got.at == prev.at && got.aux < prev.aux {
			t.Fatal("equal times not popped in scheduling order")
		}
		prev = got
	}
	if q.pop(&got) {
		t.Fatal("queue not empty")
	}
	if _, ok := q.peekTime(); ok {
		t.Fatal("peekTime on empty queue")
	}
}

func TestQueueFixAfterRetime(t *testing.T) {
	q := newQueue(0)
	for i := range 100 {
		it := item{at: core.Time(i)}
		q.push(&it)
	}
	for i := range q.items {
		q.items[i].at = core.Time(1000 - q.items[i].order)
	}
	q.fix()
	var got item
	q.pop(&got)
	if got.order != 100 {
		t.Fatalf("after fix first order = %d, want 100", got.order)
	}
}

// peekTime returns the time of the earliest item. It reports false when
// empty.
func (q *queue) peekTime() (core.Time, bool) {
	if len(q.items) == 0 {
		return 0, false
	}
	return q.items[0].at, true
}
