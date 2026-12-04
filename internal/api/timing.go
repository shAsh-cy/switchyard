package api

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// StageSource reports where a payment spent its time inside the actors,
// such as runtime.Timings.
type StageSource interface {
	// Take returns the stages of txn and forgets them.
	Take(txn core.TxnID) (runtime.Stages, bool)
}

// timingEntry is one named duration of a request.
type timingEntry struct {
	name string
	dur  time.Duration
}

// maxTimingEntries is the capacity reserved for a request's own entries.
const maxTimingEntries = 12

// paymentTiming collects the stages of one POST /v1/payments for the
// Server-Timing response header. A nil *paymentTiming records nothing, so
// handlers call it unconditionally; it is non-nil only when Deps.Stages is
// set.
type paymentTiming struct {
	start   time.Time
	entries []timingEntry
	txn     core.TxnID
}

func (s *Server) newTiming() *paymentTiming {
	if s.deps.Stages == nil {
		return nil
	}
	return &paymentTiming{start: time.Now(), entries: make([]timingEntry, 0, maxTimingEntries)}
}

// mark records the time elapsed since from under name and returns now.
func (t *paymentTiming) mark(name string, from time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	now := time.Now()
	t.entries = append(t.entries, timingEntry{name: name, dur: now.Sub(from)})
	return now
}

// add records d under name.
func (t *paymentTiming) add(name string, d time.Duration) {
	if t != nil {
		t.entries = append(t.entries, timingEntry{name: name, dur: d})
	}
}

// now returns the current time, or the zero time when not timing.
func (t *paymentTiming) now() time.Time {
	if t == nil {
		return time.Time{}
	}
	return time.Now()
}

// setTxn records the payment the request is about.
func (t *paymentTiming) setTxn(txn core.TxnID) {
	if t != nil {
		t.txn = txn
	}
}

// writeHeader sets the Server-Timing header from the request's entries and
// the payment's stages inside the actors. Durations are in milliseconds.
// Besides durations it reports, as descriptions, the number of durable
// actor commits that held a step of the payment and each one's duration.
func (t *paymentTiming) writeHeader(h http.Header, stages StageSource) {
	if t == nil || t.txn == 0 {
		return
	}
	end := time.Now()
	var b strings.Builder
	for _, e := range t.entries {
		appendTiming(&b, e.name, e.dur)
	}
	if st, ok := stages.Take(t.txn); ok {
		for r := range runtime.RoleCount {
			appendTiming(&b, r.String()+"-queue", st.Queue[r])
			appendTiming(&b, r.String()+"-commit", st.Commit[r])
		}
		if !st.SwitchCommitted.IsZero() {
			appendTiming(&b, "terminal-to-response", end.Sub(st.SwitchCommitted))
		}
		b.WriteString(", commits;desc=")
		b.WriteString(strconv.Itoa(st.Commits()))
		b.WriteString(", commit-each;desc=\"")
		for i, d := range st.Each {
			if i > 0 {
				b.WriteByte(' ')
			}
			b.WriteString(formatMillis(d))
		}
		b.WriteByte('"')
	}
	appendTiming(&b, "total", end.Sub(t.start))
	h.Set("Server-Timing", b.String())
}

func appendTiming(b *strings.Builder, name string, d time.Duration) {
	if b.Len() > 0 {
		b.WriteString(", ")
	}
	b.WriteString(name)
	b.WriteString(";dur=")
	b.WriteString(formatMillis(d))
}

// formatMillis formats d in milliseconds with microsecond precision.
func formatMillis(d time.Duration) string {
	return strconv.FormatFloat(float64(d.Microseconds())/float64(time.Millisecond/time.Microsecond), 'f', 3, 64)
}
