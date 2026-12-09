package runtime

import (
	"crypto/rand"
	"encoding/binary"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Timebase is the wall-clock source of the runtime. Production uses
// SystemTime; tests inject a manual implementation so that they never sleep.
type Timebase interface {
	// Now returns the current wall-clock time.
	Now() time.Time
	// AfterFunc calls f in its own goroutine once d has elapsed.
	AfterFunc(d time.Duration, f func())
}

// SystemTime is the Timebase backed by the time package.
type SystemTime struct{}

// Now returns time.Now().
func (SystemTime) Now() time.Time { return time.Now() }

// AfterFunc schedules f with time.AfterFunc.
func (SystemTime) AfterFunc(d time.Duration, f func()) { time.AfterFunc(d, f) }

// SteadyTime is a Timebase whose Now advances with the monotonic clock
// from the wall-clock time it was started at, so a jump of the system's
// wall clock (an NTP step, a virtual machine resynchronising after the
// host slept) never moves the times the process reports. A payment whose
// credit deadline fired 2 s after its reserve reads 2 s apart, not the
// size of a clock step between them (design review 11, finding 1).
type SteadyTime struct {
	base  time.Time
	since func(time.Time) time.Duration
}

// NewSteadyTime starts a SteadyTime at the current wall-clock time.
func NewSteadyTime() *SteadyTime { return NewSteadyTimeFrom(time.Now(), time.Since) }

// NewSteadyTimeFrom starts a SteadyTime at base, reading elapsed time with
// since (time.Since in production, which uses base's monotonic reading).
func NewSteadyTimeFrom(base time.Time, since func(time.Time) time.Duration) *SteadyTime {
	return &SteadyTime{base: base, since: since}
}

// Now returns the start time plus the monotonic time elapsed since.
func (s *SteadyTime) Now() time.Time { return s.base.Add(s.since(s.base)) }

// AfterFunc schedules f with time.AfterFunc, which runs on the monotonic clock.
func (*SteadyTime) AfterFunc(d time.Duration, f func()) { time.AfterFunc(d, f) }

// CoreTime converts a wall-clock time to a core.Time in Unix nanoseconds.
func CoreTime(t time.Time) core.Time { return core.Time(t.UnixNano()) }

// nodeClock is the core.Clock of one actor. Now reads the wall clock. Arm
// buffers the timer in the current drain's group; it is scheduled only
// after the drain commits.
type nodeClock struct {
	time  Timebase
	group *group
}

func (c *nodeClock) Now() core.Time { return CoreTime(c.time.Now()) }

func (c *nodeClock) Arm(d core.Duration, t core.Timer) {
	c.group.Arm(armed{after: time.Duration(d), timer: t})
}

// CryptoRand is a core.Rand backed by crypto/rand.
type CryptoRand struct{}

// Uint64 returns 64 random bits.
func (CryptoRand) Uint64() uint64 {
	var b [8]byte
	// crypto/rand.Read never returns an error and always fills b (Go 1.24+).
	_, _ = rand.Read(b[:])
	return binary.LittleEndian.Uint64(b[:])
}
