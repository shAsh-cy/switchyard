package api

import (
	"container/list"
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
	mu      sync.Mutex
	rate    Rate
	maxKeys int
	now     func() time.Time
	buckets map[string]*list.Element
	// lru orders the buckets from most (front) to least recently used.
	lru list.List
}

type bucket struct {
	key    string
	tokens float64
	last   time.Time
}

func newLimiter(rate Rate, maxKeys int, now func() time.Time) *limiter {
	return &limiter{rate: rate, maxKeys: max(maxKeys, 1), now: now, buckets: map[string]*list.Element{}}
}

// allow takes one token for key. If none is left it returns false and how
// long until one is available.
func (l *limiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.bucket(key, now)
	l.refill(b, now)
	if b.tokens < 1 {
		return false, time.Duration((1 - b.tokens) / l.rate.PerSecond * float64(time.Second))
	}
	b.tokens--
	return true, 0
}

// bucket returns key's bucket, marked as the most recently used, creating
// it full and evicting the least recently used one if the table is full.
func (l *limiter) bucket(key string, now time.Time) *bucket {
	if e, ok := l.buckets[key]; ok {
		l.lru.MoveToFront(e)
		b, _ := e.Value.(*bucket)
		return b
	}
	if len(l.buckets) >= l.maxKeys {
		if oldest := l.lru.Back(); oldest != nil {
			b, _ := l.lru.Remove(oldest).(*bucket)
			delete(l.buckets, b.key)
		}
	}
	b := &bucket{key: key, tokens: float64(l.rate.Burst), last: now}
	l.buckets[key] = l.lru.PushFront(b)
	return b
}

// available reports whether key has a token left, without taking it or
// creating a bucket, and if not, how long until one is available.
func (l *limiter) available(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e, ok := l.buckets[key]
	if !ok {
		return true, 0
	}
	b, _ := e.Value.(*bucket)
	l.refill(b, l.now())
	if b.tokens < 1 {
		return false, time.Duration((1 - b.tokens) / l.rate.PerSecond * float64(time.Second))
	}
	return true, 0
}

func (l *limiter) refill(b *bucket, now time.Time) {
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		b.tokens = min(float64(l.rate.Burst), b.tokens+elapsed*l.rate.PerSecond)
	}
	b.last = now
}
