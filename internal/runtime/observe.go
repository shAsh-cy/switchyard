package runtime

import (
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// CauseKind says what kind of input an actor was processing when it
// produced an event.
type CauseKind uint8

// Cause kinds.
const (
	CauseNone CauseKind = iota
	// CauseMessage is a delivered message.
	CauseMessage
	// CauseTimer is a fired timer.
	CauseTimer
	// CauseRecover is the recovery that follows a start or restart.
	CauseRecover
)

// Cause describes the input that produced an event.
type Cause struct {
	Kind   CauseKind
	Msg    core.MsgKind
	Result core.Result
	From   core.NodeID
	Timer  core.TimerKind
}

// String names the cause for humans, for example "CreditReply DECLINED from
// bank2" or "timer CreditDeadline". It is shorter than 64 bytes.
func (c Cause) String() string {
	switch c.Kind {
	case CauseMessage:
		s := c.Msg.String()
		if c.Result != core.ResultNone {
			s += " " + c.Result.String()
		}
		return s + " from " + c.From.String()
	case CauseTimer:
		return "timer " + c.Timer.String()
	case CauseRecover:
		return "recover"
	case CauseNone:
	}
	return ""
}

// Observation is one event released by the runtime after its commit, with
// the wall-clock time it was observed and the input that caused it. Seq is
// stamped by the runtime and increases across all actors.
type Observation struct {
	Event core.Event
	At    time.Time
	Cause Cause
}

// Sink receives observations. Record is called from actor goroutines (or,
// downstream of a Forwarder, from the forwarder's goroutine), after
// the commit of the step that produced the event, so implementations must be
// safe for concurrent use and must not retain o.
type Sink interface {
	Record(o *Observation)
}

// Forwarder is a Sink that finishes its work on an observation later, for
// example on its own goroutine, and then records it to the Sink given to
// Forward, in the order observed. Forward is called once, before the first
// observation.
type Forwarder interface {
	Sink
	Forward(next Sink)
}

// Sinks forwards each observation to several sinks in order.
type Sinks []Sink

// Record forwards o to every sink.
func (s Sinks) Record(o *Observation) {
	for _, k := range s {
		k.Record(o)
	}
}

// bufferedObserver is the core.Observer of an actor. It copies each event
// into the drain's effects with the current wall time and cause.
type bufferedObserver struct {
	time  Timebase
	fx    *effects
	cause *Cause
}

func (b *bufferedObserver) Observe(e *core.Event) {
	b.fx.events = append(b.fx.events, Observation{Event: *e, At: b.time.Now(), Cause: *b.cause})
}
