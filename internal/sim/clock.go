package sim

import (
	"math/bits"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// clockModel maps global virtual time to a node's local time: an offset, a
// constant rate (one million plus the drift in parts per million), and
// jumps. Between jumps local time is
//
//	baseL + (g - baseG) * rate / 1e6
//
// rounded down. A jump rebases the mapping at the current global time.
type clockModel struct {
	baseG core.Time
	baseL core.Time
	rate  uint64
}

// Bounds that keep the 128-bit intermediate products of the clock
// arithmetic within range: the rate stays within a factor of two of real
// time, and a single local delay is capped at about 13 days.
const (
	minClockRate  = int64(Million) / 2
	maxClockRate  = 2 * int64(Million)
	maxLocalDelay = core.Duration(1) << 50
)

// newClockModel returns a clock that reads offset at global time zero and
// runs fast by driftPPM parts per million (slow when negative). The rate is
// clamped to [0.5, 2] times real time.
func newClockModel(offset core.Duration, driftPPM int64) clockModel {
	rate := min(max(int64(Million)+driftPPM, minClockRate), maxClockRate)
	return clockModel{baseL: core.Time(offset), rate: uint64(rate)}
}

// local returns the local time at global time g, which must not precede the
// last jump.
func (c *clockModel) local(g core.Time) core.Time {
	dg := uint64(g - c.baseG)
	hi, lo := bits.Mul64(dg, c.rate)
	q, _ := bits.Div64(hi, lo, uint64(Million))
	return c.baseL + core.Time(q)
}

// globalDelay returns the smallest global duration over which the local
// clock advances by at least dl. Non-positive dl gives zero.
func (c *clockModel) globalDelay(dl core.Duration) core.Duration {
	if dl <= 0 {
		return 0
	}
	dl = min(dl, maxLocalDelay)
	hi, lo := bits.Mul64(uint64(dl), uint64(Million))
	q, r := bits.Div64(hi, lo, c.rate)
	if r != 0 {
		q++
	}
	return core.Duration(q)
}

// jump moves the local clock by j (negative moves it backwards) at global
// time now.
func (c *clockModel) jump(now core.Time, j core.Duration) {
	l := c.local(now)
	c.baseG = now
	c.baseL = l.Add(j)
}

// timerScheduler is what a node clock needs from the event loop.
type timerScheduler interface {
	// now returns the current global virtual time.
	now() core.Time
	// scheduleTimer queues t for node at global time at. localTarget is the
	// local time at which it is due.
	scheduleTimer(node core.NodeID, at core.Time, localTarget core.Time, t core.Timer)
}

// nodeClock is a node's core.Clock.
type nodeClock struct {
	model clockModel
	sched timerScheduler
	node  core.NodeID
}

// Now implements core.Clock.
func (c *nodeClock) Now() core.Time { return c.model.local(c.sched.now()) }

// Arm implements core.Clock. The timer fires once the local clock has
// advanced by d, so clock jumps move it: see dueAt.
func (c *nodeClock) Arm(d core.Duration, t core.Timer) {
	now := c.sched.now()
	target := c.model.local(now).Add(d)
	c.sched.scheduleTimer(c.node, now.Add(c.model.globalDelay(d)), target, t)
}

// dueAt returns the global time at which local time reaches target, given
// the current global time now. It never returns a time before now.
func (c *nodeClock) dueAt(now core.Time, target core.Time) core.Time {
	return now.Add(c.model.globalDelay(target.Sub(c.model.local(now))))
}
