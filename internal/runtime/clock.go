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

// CoreTime converts a wall-clock time to a core.Time in Unix nanoseconds.
func CoreTime(t time.Time) core.Time { return core.Time(t.UnixNano()) }

// nodeClock is the core.Clock of one actor. Now reads the wall clock. Arm
// buffers the timer as an effect of the current drain; the loop schedules it
// only after the drain commits.
type nodeClock struct {
	time Timebase
	fx   *effects
}

func (c *nodeClock) Now() core.Time { return CoreTime(c.time.Now()) }

func (c *nodeClock) Arm(d core.Duration, t core.Timer) {
	c.fx.arms = append(c.fx.arms, armed{after: time.Duration(d), timer: t})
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
