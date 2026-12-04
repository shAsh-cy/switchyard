package api

import (
	"container/list"
	"sync"
)

// lru is a map that holds at most max entries: adding a new key beyond
// that forgets the least recently used one, so the map never refuses a key
// and never grows past its bound. It is safe for concurrent use.
type lru[K comparable, V any] struct {
	mu      sync.Mutex
	max     int
	entries map[K]*list.Element
	// order runs from the most (front) to the least recently used entry.
	order list.List
}

type lruEntry[K comparable, V any] struct {
	key   K
	value V
}

func newLRU[K comparable, V any](maxEntries int) *lru[K, V] {
	return &lru[K, V]{max: max(maxEntries, 1), entries: map[K]*list.Element{}}
}

// get returns the value of key and marks it as the most recently used.
func (c *lru[K, V]) get(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[key]
	if ok {
		c.order.MoveToFront(e)
	}
	return value[K, V](e)
}

// peek returns the value of key without marking it as used.
func (c *lru[K, V]) peek(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return value[K, V](c.entries[key])
}

// value returns the value held by e, or false if e is nil.
func value[K comparable, V any](e *list.Element) (V, bool) {
	if e == nil {
		var zero V
		return zero, false
	}
	ent, _ := e.Value.(*lruEntry[K, V])
	return ent.value, true
}

// put stores value under key as the most recently used entry.
func (c *lru[K, V]) put(key K, value V) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[key]; ok {
		ent, _ := e.Value.(*lruEntry[K, V])
		ent.value = value
		c.order.MoveToFront(e)
		return
	}
	if len(c.entries) >= c.max {
		if oldest := c.order.Back(); oldest != nil {
			ent, _ := c.order.Remove(oldest).(*lruEntry[K, V])
			delete(c.entries, ent.key)
		}
	}
	c.entries[key] = c.order.PushFront(&lruEntry[K, V]{key: key, value: value})
}
