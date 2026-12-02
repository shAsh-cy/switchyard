package trace

import (
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// ErrSequence reports an event whose Seq is not one more than the previous
// recorded event's. Sequence numbers are implicit in the file, so a gap would
// silently shift every later event.
var ErrSequence = errors.New("trace: event sequence gap")

// Recorder is a core.Observer that encodes every event it receives into an
// in-memory trace. It appends into one buffer that grows geometrically and is
// kept across Reset, so steady-state recording does not allocate per event.
type Recorder struct {
	buf []byte
	n   uint64
	err error
}

// NewRecorder returns a Recorder whose trace starts with h. eventsHint
// pre-sizes the buffer for that many records; it may be zero.
func NewRecorder(h Header, eventsHint int) *Recorder {
	r := &Recorder{}
	r.buf = make([]byte, 0, HeaderSize+RecordSize*max(eventsHint, 0))
	r.Reset(h)
	return r
}

// Reset discards recorded events, keeps the buffer, and starts a new trace
// with header h.
func (r *Recorder) Reset(h Header) {
	r.buf = h.AppendBinary(r.buf[:0])
	r.n = 0
	r.err = nil
}

// SetHeader rewrites the header in place. The simulator learns some header
// fields, such as the profile digest, only after the run starts.
func (r *Recorder) SetHeader(h Header) {
	h.AppendBinary(r.buf[:0])
}

// Observe implements core.Observer. Events must arrive with Seq 1, 2, 3, and
// so on; the first gap is reported by Err.
func (r *Recorder) Observe(e *core.Event) {
	if e.Seq != r.n+1 && r.err == nil {
		r.err = fmt.Errorf("record %d has seq %d: %w", r.n+1, e.Seq, ErrSequence)
	}
	r.buf = AppendRecord(r.buf, e)
	r.n++
}

// Len returns the number of recorded events.
func (r *Recorder) Len() int { return int(r.n) }

// Err returns the first sequence error, or nil.
func (r *Recorder) Err() error { return r.err }

// Bytes returns the complete trace file. The slice aliases the Recorder's
// buffer and is valid until the next Observe or Reset.
func (r *Recorder) Bytes() []byte { return r.buf }

// Hash returns the trace hash: SHA-256 of the complete trace file.
func Hash(file []byte) [sha256.Size]byte { return sha256.Sum256(file) }
