package testfile

import (
	"sync"
	"testing"
)

func TestExempt(t *testing.T) {
	var mu sync.Mutex
	mu.Lock()
	defer mu.Unlock()
	ch := make(chan float64, 1)
	ch <- 1.5
	go func() {}()
	for range map[int]int{} {
	}
	t.Log(<-ch)
}
