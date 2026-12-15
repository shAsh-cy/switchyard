package core

import "github.com/shAsh-cy/switchyard/internal/core/mutation"

// Retention decides when an actor may prune a settled record
// (docs/adr/0023-prune-settled-records.md). A record is settled once its
// state can no longer change; the actor reports it with Settle and every
// message about it with Touch. A settled record is due for pruning once no
// message about it has arrived for the window, measured on the actor's own
// clock.
//
// Pruning is safe only under an assumption that no clock can check: a
// message about a payment never reaches an actor more than the window
// after the previous message about it, once the payment is settled there.
// The window must therefore exceed the longest silence a sender can keep
// while it still has something to say about the payment, plus the longest
// time a message can spend in flight.
//
// The last-message times live in memory only. Recover settles every loaded
// record at the time of the recovery, which only delays pruning.
//
// K is the key the actor prunes by: a TxnID or an IdemKey. A zero window
// turns retention off: Settle and Touch do nothing and nothing is due.
type Retention[K ~uint64] struct {
	window Duration
	// last holds the time of the last message about each settled key. It
	// is made by the first Settle or by Reserve.
	last map[K]Time
	// queue lists settled keys from head in the order they were queued.
	// An entry whose key was touched after it was queued goes to the back
	// when it reaches the front. A key is never pruned before its window
	// has passed, but may be pruned up to a few sweeps late.
	queue []retained[K]
	head  int
	// armed is set while the actor has a prune timer pending.
	armed bool
}

type retained[K ~uint64] struct {
	key   K
	since Time
}

// sweepDivisor bounds how often a sweep runs: at most once per
// window/sweepDivisor.
const sweepDivisor = 4

// NewRetention returns the retention of an actor with the given window.
// Mutation M18 prunes after a tenth of the window, below the bound the
// window is chosen to exceed.
func NewRetention[K ~uint64](window Duration, mut mutation.Set) Retention[K] {
	if mut.Has(mutation.M18) {
		// A tenth of the window is still longer than one retry interval.
		const tooEarly = 10
		window /= tooEarly
	}
	return Retention[K]{window: max(window, 0)}
}

// Reserve makes room for n settled keys before any is settled, so that an
// actor settling every record it recovers does not grow the tables one key
// at a time.
func (r *Retention[K]) Reserve(n int) {
	if r.window <= 0 || len(r.last) > 0 || len(r.queue) > 0 {
		return
	}
	r.last = make(map[K]Time, n)
	r.queue = make([]retained[K], 0, n)
	r.head = 0
}

// Enabled reports whether the actor prunes at all.
func (r *Retention[K]) Enabled() bool { return r.window > 0 }

// Settle records that k is settled and that a message about it arrives
// now, and arms the actor's prune timer on c if none is pending.
func (r *Retention[K]) Settle(k K, c Clock) {
	if r.window <= 0 {
		return
	}
	if r.last == nil {
		r.last = make(map[K]Time)
	}
	now := c.Now()
	if _, ok := r.last[k]; !ok {
		r.queue = append(r.queue, retained[K]{key: k, since: now})
	}
	r.last[k] = now
	r.arm(now, c)
}

// Touch records that a message about k arrives now, if k is settled.
func (r *Retention[K]) Touch(k K, c Clock) {
	if r.window <= 0 {
		return
	}
	if _, ok := r.last[k]; ok {
		r.last[k] = c.Now()
	}
}

// Expired runs when the prune timer (TimerPrune) fires. It removes every
// settled key that has had no message for the window and appends it to
// dst, oldest first, and arms the timer again on c if keys remain.
func (r *Retention[K]) Expired(c Clock, dst []K) []K {
	r.armed = false
	if r.window <= 0 {
		return dst
	}
	now := c.Now()
	for r.head < len(r.queue) {
		e := r.queue[r.head]
		last, ok := r.last[e.key]
		if ok && now.Sub(last) < r.window {
			if last == e.since {
				break
			}
			// Touched since it was queued: queue it again behind the
			// others, as of its last message.
			r.queue = append(r.queue, retained[K]{key: e.key, since: last})
		} else if ok {
			delete(r.last, e.key)
			dst = append(dst, e.key)
		}
		r.head++
	}
	r.compact()
	r.arm(now, c)
	return dst
}

// Sweep runs when the prune timer fires. It takes the expired keys (see
// Expired) into dst, stages the deletion of each into b with stage, and
// commits b in one Update on env.Store. Only then does it call forget for
// each key, to drop it from the actor's memory, and prune the store. It
// returns dst, so that the caller can reuse its storage.
func (r *Retention[K]) Sweep(env *Env, b *Batch, dst []K, stage func(K, *Batch), forget func(K)) ([]K, error) {
	dst = r.Expired(env.Clock, dst[:0])
	if len(dst) == 0 {
		return dst, nil
	}
	b.Reset()
	for _, k := range dst {
		stage(k, b)
	}
	if err := env.Store.Update(b); err != nil {
		return dst, err
	}
	for _, k := range dst {
		forget(k)
	}
	return dst, env.Store.Prune()
}

// arm arms the prune timer for the front of the queue unless one is
// pending or nothing is queued. A sweep runs at most once per
// window/sweepDivisor.
func (r *Retention[K]) arm(now Time, c Clock) {
	if r.armed || r.head == len(r.queue) {
		return
	}
	r.armed = true
	due := r.queue[r.head].since.Add(r.window).Sub(now)
	c.Arm(max(due, r.window/sweepDivisor), Timer{Kind: TimerPrune})
}

// compact drops the consumed front of the queue once it is at least half
// of the queue, so that the queue's storage is reused without growing.
func (r *Retention[K]) compact() {
	if r.head == 0 || r.head < len(r.queue)/2 {
		return
	}
	n := copy(r.queue, r.queue[r.head:])
	r.queue = r.queue[:n]
	r.head = 0
}
