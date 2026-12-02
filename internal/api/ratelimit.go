package api

import (
	"sync"
	"time"
)

// Rate is a token-bucket rate: Burst tokens refilled at PerSecond.
type Rate struct {
	PerSecond float64
	Burst     int
}

// limiter is a set of token buckets, one per key (an IP address or an API
// key ID). It holds at most maxKeys buckets; when full it first forgets
// buckets that have refilled completely, which behave like new ones.
type limiter struct {
	mu      sync.Mutex
	rate    Rate
	maxKeys int
	now     func() time.Time
	buckets map[string]*bucket
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newLimiter(rate Rate, maxKeys int, now func() time.Time) *limiter {
	return &limiter{rate: rate, maxKeys: maxKeys, now: now, buckets: map[string]*bucket{}}
}

// allow takes one token for key. If none is left it returns false and how
// long until one is available.
func (l *limiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) >= l.maxKeys && !l.evict(now) {
			return false, l.interval()
		}
		b = &bucket{tokens: float64(l.rate.Burst), last: now}
		l.buckets[key] = b
	}
	l.refill(b, now)
	if b.tokens < 1 {
		return false, time.Duration((1 - b.tokens) / l.rate.PerSecond * float64(time.Second))
	}
	b.tokens--
	return true, 0
}

func (l *limiter) refill(b *bucket, now time.Time) {
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		b.tokens = min(float64(l.rate.Burst), b.tokens+elapsed*l.rate.PerSecond)
	}
	b.last = now
}

// evict forgets every full bucket and reports whether any was forgotten.
func (l *limiter) evict(now time.Time) bool {
	n := len(l.buckets)
	for k, b := range l.buckets {
		l.refill(b, now)
		if b.tokens >= float64(l.rate.Burst) {
			delete(l.buckets, k)
		}
	}
	return len(l.buckets) < n
}

func (l *limiter) interval() time.Duration {
	return time.Duration(float64(time.Second) / l.rate.PerSecond)
}
