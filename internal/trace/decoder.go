package trace

import (
	"fmt"
	"iter"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Decoder reads a trace file held in memory. It validates the header and the
// file length once; every record is then readable in O(1).
type Decoder struct {
	file   []byte
	header Header
	n      int
}

// NewDecoder validates file and returns a Decoder over it. The Decoder keeps
// a reference to file, which must not be modified afterwards.
func NewDecoder(file []byte) (*Decoder, error) {
	h, err := DecodeHeader(file)
	if err != nil {
		return nil, err
	}
	body := len(file) - HeaderSize
	if body%RecordSize != 0 {
		return nil, fmt.Errorf("length %d is not %d plus a multiple of %d: %w",
			len(file), HeaderSize, RecordSize, ErrFormat)
	}
	return &Decoder{file: file, header: h, n: body / RecordSize}, nil
}

// Header returns the decoded header.
func (d *Decoder) Header() Header { return d.header }

// Len returns the number of records.
func (d *Decoder) Len() int { return d.n }

// Record decodes the record at index i (from 0) into e. Its Seq is i+1.
func (d *Decoder) Record(i int, e *core.Event) error {
	if i < 0 || i >= d.n {
		return fmt.Errorf("index %d of %d: %w", i, d.n, ErrRange)
	}
	off := HeaderSize + i*RecordSize
	return DecodeRecord(d.file[off:off+RecordSize], uint64(i)+1, e)
}

// Event decodes the record with sequence number seq into e.
func (d *Decoder) Event(seq uint64, e *core.Event) error {
	if seq == 0 || seq > uint64(d.n) {
		return fmt.Errorf("seq %d of %d: %w", seq, d.n, ErrRange)
	}
	return d.Record(int(seq-1), e)
}

// All iterates over every record in order. The yielded pointer is reused
// between iterations; copy the event to keep it.
func (d *Decoder) All() iter.Seq[*core.Event] {
	return func(yield func(*core.Event) bool) {
		var e core.Event
		for i := 0; i < d.n; i++ {
			if d.Record(i, &e) != nil || !yield(&e) {
				return
			}
		}
	}
}

// Chain returns the causal chain that ends at seq: the root event first, then
// each event caused by the one before it, and seq last. A cause must precede
// its effect, so a cause that does not is reported as ErrFormat.
func (d *Decoder) Chain(seq uint64) ([]core.Event, error) {
	var chain []core.Event
	for seq != 0 {
		var e core.Event
		if err := d.Event(seq, &e); err != nil {
			return nil, err
		}
		chain = append(chain, e)
		if e.Cause >= seq {
			return nil, fmt.Errorf("event %d has cause %d: %w", seq, e.Cause, ErrFormat)
		}
		seq = e.Cause
	}
	for i, j := 0, len(chain)-1; i < j; i, j = i+1, j-1 {
		chain[i], chain[j] = chain[j], chain[i]
	}
	return chain, nil
}
