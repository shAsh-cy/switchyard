//go:build mutation

package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestWALM09AcceptsTornRecord shows the injected bug: recovery keeps the
// whole operations of a torn final record, so half a batch becomes durable.
func TestWALM09AcceptsTornRecord(t *testing.T) {
	m09, err := mutation.New(mutation.M09)
	if err != nil {
		t.Fatal(err)
	}
	// Keep the header, the whole first put ("two"), and part of the second.
	keep := walHeaderSize + walOpHeader + len("two") + walOpHeader + 2
	s, _ := writeTwo(t, walFault{mode: crashTorn, keep: keep}, m09)
	got := snap(t, s)
	if len(got.keys) != 2 || got.keys[key(2)] != "two" {
		t.Fatalf("keys = %v, want key 1 and the torn batch's first put", got.keys)
	}
	// The accepted prefix is resealed, so it survives a second recovery.
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	if again := snap(t, s); len(again.keys) != 2 {
		t.Fatalf("after second recovery keys = %v", again.keys)
	}

	// Without M09 the same torn write is discarded entirely.
	clean, _ := writeTwo(t, walFault{mode: crashTorn, keep: keep}, mutation.Set{})
	if got := snap(t, clean); len(got.keys) != 1 {
		t.Fatalf("without M09 keys = %v", got.keys)
	}
}

func TestWALM09ConformanceUnaffected(t *testing.T) {
	m09, err := mutation.New(mutation.M09)
	if err != nil {
		t.Fatal(err)
	}
	// Torn records only arise from faults, so a fault-free store with M09
	// still conforms.
	s, _ := writeTwo(t, walFault{}, m09)
	if got := snap(t, s); len(got.keys) != 3 {
		t.Fatalf("keys = %v", got.keys)
	}
}
