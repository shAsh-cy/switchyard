package api

import "testing"

func TestLRUForgetsTheLeastRecentlyUsed(t *testing.T) {
	c := newLRU[string, int](2)
	c.put("a", 1)
	c.put("b", 2)
	if v, ok := c.get("a"); !ok || v != 1 {
		t.Fatalf("a = %d, %v", v, ok)
	}
	// peek does not count as a use: b stays the least recently used.
	if v, ok := c.peek("b"); !ok || v != 2 {
		t.Fatalf("b = %d, %v", v, ok)
	}
	c.put("c", 3)
	if _, ok := c.peek("b"); ok {
		t.Fatal("b was kept beyond the bound")
	}
	c.put("a", 4)
	if v, _ := c.get("a"); v != 4 || len(c.entries) != 2 {
		t.Fatalf("a = %d with %d entries", v, len(c.entries))
	}
}
