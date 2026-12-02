package pgstore

import (
	"math"
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestParsePoolConfigDefaultsAndOverrides(t *testing.T) {
	cfg, err := ParsePoolConfig("postgres://u@127.0.0.1:1/db?statement_timeout=250ms")
	if err != nil {
		t.Fatal(err)
	}
	p := cfg.ConnConfig.RuntimeParams
	if p["statement_timeout"] != "250ms" {
		t.Fatalf("statement_timeout = %q, want the connection string's value", p["statement_timeout"])
	}
	if p["synchronous_commit"] != "on" || p["idle_in_transaction_session_timeout"] == "" {
		t.Fatalf("session defaults missing: %v", p)
	}
	if _, err := ParsePoolConfig("postgres://%zz"); err == nil {
		t.Fatal("invalid connection string accepted")
	}
}

func TestIDEncodingPreservesUnsignedOrder(t *testing.T) {
	ids := []uint64{0, 1, math.MaxInt64, 1 << 63, (1 << 63) + 1, math.MaxUint64 - 1, math.MaxUint64}
	for i, id := range ids {
		if decodeID(encodeID(id)) != id {
			t.Fatalf("round trip of %d failed", id)
		}
		if i > 0 && encodeID(ids[i-1]) >= encodeID(id) {
			t.Fatalf("encodeID(%d) >= encodeID(%d)", ids[i-1], id)
		}
	}
}

func TestCollapseKeepsLastOpPerKey(t *testing.T) {
	k1 := core.Key{Space: core.SpaceTxn, ID: 1}
	k2 := core.Key{Space: core.SpaceTxn, ID: 2}
	k3 := core.Key{Space: core.SpaceAccount, ID: 3}
	var b core.Batch
	b.Put(k1, []byte("a"))
	b.Append([]byte("r1"))
	b.Delete(k1)
	b.Put(k2, []byte("b"))
	b.Put(k2, []byte("c"))
	b.Delete(k3)
	b.Put(k1, nil)
	b.Append(nil)
	a := collapse(&b)
	if !slices.Equal(a.delIDs, []int64{encodeID(3)}) || !slices.Equal(a.delSpaces, []int16{int16(core.SpaceAccount)}) {
		t.Fatalf("deletes = %v %v", a.delSpaces, a.delIDs)
	}
	if !slices.Equal(a.putIDs, []int64{encodeID(2), encodeID(1)}) {
		t.Fatalf("puts = %v", a.putIDs)
	}
	if string(a.putValues[0]) != "c" || a.putValues[1] == nil || len(a.putValues[1]) != 0 {
		t.Fatalf("put values = %q", a.putValues)
	}
	if len(a.records) != 2 || string(a.records[0]) != "r1" || a.records[1] == nil {
		t.Fatalf("records = %q", a.records)
	}
}
