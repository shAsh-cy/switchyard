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
// key ID). It holds at most maxKeys buckets; a new key beyond that evicts
// the least recently used bucket, so the table never refuses a key and
// never grows past its bound. An evicted key starts again with a full
// bucket if it returns, which takes maxKeys other keys used after it.
type limiter struct {
	// mu makes taking a token atomic with reading the bucket.
	mu      sync.Mutex
	rate    Rate
	now     func() time.Time
	buckets *lru[string, *bucket]
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newLimiter(rate Rate, maxKeys int, now func() time.Time) *limiter {
	return &limiter{rate: rate, now: now, buckets: newLRU[string, *bucket](maxKeys)}
}

// allow takes one token for key. If none is left it returns false and how
// long until one is available.
func (l *limiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b, ok := l.buckets.get(key)
	if !ok {
		b = &bucket{tokens: float64(l.rate.Burst), last: now}
		l.buckets.put(key, b)
	}
	l.refill(b, now)
	if b.tokens < 1 {
		return false, l.wait(b)
	}
	b.tokens--
	return true, 0
}

// available reports whether key has a token left, without taking it or
// creating a bucket, and if not, how long until one is available.
func (l *limiter) available(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets.peek(key)
	if !ok {
		return true, 0
	}
	l.refill(b, l.now())
	if b.tokens < 1 {
		return false, l.wait(b)
	}
	return true, 0
}

// wait is how long until b holds one token.
func (l *limiter) wait(b *bucket) time.Duration {
	return time.Duration((1 - b.tokens) / l.rate.PerSecond * float64(time.Second))
}

func (l *limiter) refill(b *bucket, now time.Time) {
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		b.tokens = min(float64(l.rate.Burst), b.tokens+elapsed*l.rate.PerSecond)
	}
	b.last = now
}
