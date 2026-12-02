package trace_test

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

const goldenDir = "../../testdata/trace"

// TestPostingGolden decodes the worked example from docs/TRACE_FORMAT.md and
// checks every field.
func TestPostingGolden(t *testing.T) {
	file, err := os.ReadFile(filepath.Join(goldenDir, "posting.bin"))
	if err != nil {
		t.Fatal(err)
	}
	d, err := trace.NewDecoder(file)
	if err != nil {
		t.Fatal(err)
	}
	wantHeader := trace.Header{Seed: 1, Mutations: 0, ProfileDigest: 0, Nodes: 5, Banks: 2}
	if d.Header() != wantHeader {
		t.Fatalf("header = %+v, want %+v", d.Header(), wantHeader)
	}
	if d.Len() != 1 {
		t.Fatalf("records = %d, want 1", d.Len())
	}
	var e core.Event
	if err := d.Record(0, &e); err != nil {
		t.Fatal(err)
	}
	want := core.Event{
		Seq:      1,
		Time:     1500000,
		Cause:    41,
		Txn:      7,
		MsgID:    0,
		Amount:   50000,
		Account:  core.NewAccountID(3, 16),
		Account2: core.NewAccountID(3, core.AcctHolds),
		Kind:     core.EvPosting,
		Node:     3,
		Peer:     0,
		Msg:      core.MsgDebitReserve,
	}
	if e != want {
		t.Fatalf("record = %+v\nwant     %+v", e, want)
	}
	if uint64(e.Account) != 0x0300000000000010 || uint64(e.Account2) != 0x0300000000000002 {
		t.Fatalf("accounts = %#x %#x", uint64(e.Account), uint64(e.Account2))
	}
	// Re-encoding must reproduce the file byte for byte.
	r := trace.NewRecorder(wantHeader, 1)
	r.Observe(&e)
	if !bytes.Equal(r.Bytes(), file) {
		t.Fatalf("re-encoded posting.bin differs:\n got %x\nwant %x", r.Bytes(), file)
	}
}

func TestRecorderRoundTrip(t *testing.T) {
	h := trace.Header{Seed: 99, Mutations: 1 << 4, ProfileDigest: 0xdeadbeef, Nodes: 6, Banks: 3}
	r := trace.NewRecorder(trace.Header{}, 0)
	r.Reset(h)
	events := allKindsEvents()
	for i := range events {
		r.Observe(&events[i])
	}
	if r.Err() != nil || r.Len() != len(events) {
		t.Fatalf("err %v len %d", r.Err(), r.Len())
	}
	d, err := trace.NewDecoder(r.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if d.Header() != h {
		t.Fatalf("header %+v", d.Header())
	}
	i := 0
	for e := range d.All() {
		if *e != events[i] {
			t.Fatalf("record %d = %+v, want %+v", i, *e, events[i])
		}
		i++
	}
	if i != len(events) {
		t.Fatalf("iterated %d records", i)
	}
}

func TestRecorderSetHeader(t *testing.T) {
	r := trace.NewRecorder(trace.Header{Seed: 5, Nodes: 5, Banks: 2}, 4)
	e := core.Event{Seq: 1, Kind: core.EvPhase, Result: core.Result(core.PhaseFault)}
	r.Observe(&e)
	r.SetHeader(trace.Header{Seed: 5, Nodes: 5, Banks: 2, ProfileDigest: 77})
	d, err := trace.NewDecoder(r.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if d.Header().ProfileDigest != 77 || d.Len() != 1 {
		t.Fatalf("header %+v len %d", d.Header(), d.Len())
	}
}

func TestRecorderReportsSequenceGap(t *testing.T) {
	r := trace.NewRecorder(trace.Header{}, 0)
	r.Observe(&core.Event{Seq: 1})
	r.Observe(&core.Event{Seq: 3})
	if !errors.Is(r.Err(), trace.ErrSequence) {
		t.Fatalf("err = %v", r.Err())
	}
}

func TestRecorderDoesNotAllocatePerEvent(t *testing.T) {
	const n = 1000
	r := trace.NewRecorder(trace.Header{}, n)
	e := core.Event{Kind: core.EvSend}
	allocs := testing.AllocsPerRun(1, func() {
		r.Reset(trace.Header{})
		for i := uint64(1); i <= n; i++ {
			e.Seq = i
			r.Observe(&e)
		}
	})
	if allocs != 0 {
		t.Fatalf("allocations per run = %v, want 0", allocs)
	}
}

func TestDecoderRejectsMalformed(t *testing.T) {
	good := trace.NewRecorder(trace.Header{Nodes: 5, Banks: 2}, 1)
	good.Observe(&core.Event{Seq: 1, Kind: core.EvEnd})
	file := good.Bytes()
	mutate := func(f func(b []byte) []byte) []byte {
		return f(append([]byte(nil), file...))
	}
	cases := map[string][]byte{
		"short":       file[:10],
		"magic":       mutate(func(b []byte) []byte { b[0] = 'X'; return b }),
		"version":     mutate(func(b []byte) []byte { b[4] = 2; return b }),
		"record size": mutate(func(b []byte) []byte { b[6] = 32; return b }),
		"reserved":    mutate(func(b []byte) []byte { b[63] = 1; return b }),
		"length":      mutate(func(b []byte) []byte { return b[:len(b)-1] }),
	}
	for name, b := range cases {
		if _, err := trace.NewDecoder(b); !errors.Is(err, trace.ErrFormat) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestDecoderRange(t *testing.T) {
	r := trace.NewRecorder(trace.Header{}, 1)
	r.Observe(&core.Event{Seq: 1})
	d, err := trace.NewDecoder(r.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	var e core.Event
	for _, seq := range []uint64{0, 2} {
		if err := d.Event(seq, &e); !errors.Is(err, trace.ErrRange) {
			t.Errorf("seq %d: err = %v", seq, err)
		}
	}
	if err := d.Record(-1, &e); !errors.Is(err, trace.ErrRange) {
		t.Errorf("index -1: err = %v", err)
	}
}

func TestChain(t *testing.T) {
	r := trace.NewRecorder(trace.Header{}, 5)
	causes := []uint64{0, 1, 0, 2, 4}
	for i, c := range causes {
		r.Observe(&core.Event{Seq: uint64(i + 1), Cause: c})
	}
	d, err := trace.NewDecoder(r.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	chain, err := d.Chain(5)
	if err != nil {
		t.Fatal(err)
	}
	var seqs []uint64
	for _, e := range chain {
		seqs = append(seqs, e.Seq)
	}
	if want := []uint64{1, 2, 4, 5}; !equalSeqs(seqs, want) {
		t.Fatalf("chain = %v, want %v", seqs, want)
	}
}

func TestChainRejectsForwardCause(t *testing.T) {
	r := trace.NewRecorder(trace.Header{}, 2)
	r.Observe(&core.Event{Seq: 1, Cause: 2})
	r.Observe(&core.Event{Seq: 2, Cause: 1})
	d, err := trace.NewDecoder(r.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Chain(2); !errors.Is(err, trace.ErrFormat) {
		t.Fatalf("err = %v", err)
	}
}

func equalSeqs(a, b []uint64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTraceHashIsSHA256(t *testing.T) {
	// SHA-256 of the empty input, a published test vector.
	got := trace.Hash(nil)
	want := "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	if hexString(got[:]) != want {
		t.Fatalf("hash = %s", hexString(got[:]))
	}
}

func hexString(b []byte) string {
	const digits = "0123456789abcdef"
	out := make([]byte, 0, 2*len(b))
	for _, c := range b {
		out = append(out, digits[c>>4], digits[c&0xf])
	}
	return string(out)
}
