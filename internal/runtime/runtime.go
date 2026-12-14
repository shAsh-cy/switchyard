package runtime

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Defaults for Config fields left zero.
const (
	// DefaultMailboxSize is the capacity of each actor's message queue.
	DefaultMailboxSize = 4096
	// DefaultMaxDrain is the most inputs merged into one commit.
	DefaultMaxDrain = 64
	// admitDivisor sets the default admission limit to half the mailbox, so
	// protocol messages keep the other half as headroom.
	admitDivisor = 2
)

// ErrConfig reports an invalid Config, Deps, or node list.
var ErrConfig = errors.New("runtime: invalid configuration")

// Config holds the runtime limits.
type Config struct {
	// Protocol holds the protocol timeouts passed to every actor.
	Protocol core.Config
	// Banks is the number of banks, passed to every actor.
	Banks int
	// MailboxSize is the capacity of each actor's message queue.
	MailboxSize int
	// AdmitLimit is the queue length at which client requests are refused
	// with ErrOverloaded. Default MailboxSize/2.
	AdmitLimit int
	// MaxDrain is the most inputs processed and committed together.
	MaxDrain int
	// RebuildBackoff is the first pause between failed rebuilds of an actor.
	RebuildBackoff time.Duration
	// RebuildBackoffCap caps the pause between failed rebuilds.
	RebuildBackoffCap time.Duration
}

func (c *Config) applyDefaults() {
	if c.MailboxSize <= 0 {
		c.MailboxSize = DefaultMailboxSize
	}
	if c.AdmitLimit <= 0 || c.AdmitLimit > c.MailboxSize {
		c.AdmitLimit = c.MailboxSize / admitDivisor
	}
	if c.MaxDrain <= 0 {
		c.MaxDrain = DefaultMaxDrain
	}
	if c.RebuildBackoff <= 0 {
		c.RebuildBackoff = defaultRebuildBackoff
	}
	if c.RebuildBackoffCap < c.RebuildBackoff {
		c.RebuildBackoffCap = max(defaultRebuildBackoffCap, c.RebuildBackoff)
	}
}

// Deps are the collaborators of the runtime, injected from cmd/.
type Deps struct {
	Time Timebase
	Rand core.Rand
	// IDs allocates transaction IDs for the PSP.
	IDs  core.IDSource
	Auth core.Authenticator
	// Sink receives every observation after its commit. Optional.
	Sink Sink
	// Interceptors see every message in transit, in order. Optional.
	Interceptors []Interceptor
	// Client receives messages addressed to node 0. Optional.
	Client ClientHandler
	// Log receives operational logs. Optional.
	Log *slog.Logger
	// Timings, if set, receives the stage timings of every transaction:
	// mailbox waits and durable commits per role. Optional.
	Timings *Timings
	// Recovery, if set, is told about every actor that has recovered from
	// storage, before it handles any input. Optional.
	Recovery RecoveryHook
}

// RecoveryHook is told when an actor has been rebuilt from its storage,
// at start and after every failure. A read model fed by the Sink uses it
// to catch up with commits whose observations it never received: those
// still queued when the process stopped, and those of a commit whose
// outcome was unknown (ADR 0013).
type RecoveryHook interface {
	// Recovered runs on the actor's goroutine after Recover has committed
	// and before the actor handles any input, so the actor's storage does
	// not change while it runs. store is the actor's storage and actor the
	// recovered actor; neither may be retained. An error fails the
	// recovery, which is retried with backoff like any other.
	Recovered(ctx context.Context, node core.NodeID, store core.Storage, actor core.Actor) error
}

// Runtime runs a set of actors in one process.
type Runtime struct {
	cfg       Config
	deps      Deps
	transport *Transport
	nodes     []*node
	seq       atomic.Uint64
	queued    atomic.Int64
	wg        sync.WaitGroup
}

// New validates the configuration and builds the runtime. Actors are
// constructed when Start is called.
func New(cfg Config, deps Deps, specs []NodeSpec) (*Runtime, error) {
	cfg.applyDefaults()
	if deps.Time == nil || deps.Rand == nil || deps.Auth == nil {
		return nil, fmt.Errorf("%w: Time, Rand, and Auth are required", ErrConfig)
	}
	if deps.Log == nil {
		deps.Log = slog.New(slog.DiscardHandler)
	}
	rt := &Runtime{cfg: cfg, deps: deps}
	rt.transport = &Transport{auth: deps.Auth, chain: deps.Interceptors, client: deps.Client,
		admitLimit: cfg.AdmitLimit, log: deps.Log, queued: &rt.queued}
	for _, s := range specs {
		if err := rt.addNode(s); err != nil {
			return nil, err
		}
	}
	return rt, nil
}

func (rt *Runtime) addNode(s NodeSpec) error {
	if s.ID == core.NodeClient || int(s.ID) >= core.MaxNodes {
		return fmt.Errorf("%w: node id %d", ErrConfig, s.ID)
	}
	if s.Factory == nil || s.Store == nil {
		return fmt.Errorf("%w: node %s needs a factory and a store", ErrConfig, s.ID)
	}
	if rt.transport.boxes[s.ID] != nil {
		return fmt.Errorf("%w: duplicate node %s", ErrConfig, s.ID)
	}
	n := newNode(rt, s)
	rt.transport.boxes[s.ID] = n.box
	rt.nodes = append(rt.nodes, n)
	return nil
}

// Start launches one goroutine per actor. Each recovers its actor and then
// processes its mailbox until ctx ends. Call Wait to join them.
func (rt *Runtime) Start(ctx context.Context) {
	for _, n := range rt.nodes {
		rt.queued.Add(1) // the initial recovery, released by run
		rt.wg.Go(func() { n.run(ctx) })
	}
}

// Quiet reports whether no input is queued or being processed and no actor
// is recovering. Timers that are armed but have not fired do not count.
// Tests use it to advance a manual clock only when the system is idle.
func (rt *Runtime) Quiet() bool { return rt.queued.Load() == 0 }

// Wait blocks until every actor goroutine has returned.
func (rt *Runtime) Wait() { rt.wg.Wait() }

// Ready reports whether every actor has recovered and is processing.
func (rt *Runtime) Ready() bool {
	for _, n := range rt.nodes {
		if !n.ready.Load() {
			return false
		}
	}
	return true
}

// Admit submits a client request (From is set to node 0). It returns
// ErrOverloaded when the receiver's mailbox is at the admission limit.
func (rt *Runtime) Admit(m *core.Message) error { return rt.transport.Admit(m) }

// Dropped returns the number of messages the transport dropped.
func (rt *Runtime) Dropped() uint64 { return rt.transport.Dropped() }

// record stamps o with the next sequence number and passes it to the sink.
func (rt *Runtime) record(o *Observation) {
	o.Event.Seq = rt.seq.Add(1)
	o.Event.Time = CoreTime(o.At)
	if rt.deps.Sink != nil {
		rt.deps.Sink.Record(o)
	}
}
