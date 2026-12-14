package runtime_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

const testTimeout = 5 * time.Second

var testRoot = []byte("0123456789abcdef0123456789abcdef")

// echo is a test actor. For every message it writes one key with a staged
// transition event, observes one Ignored event directly, and replies to the client. A positive Amount arms a timer of that
// many nanoseconds; when it fires the actor replies again with
// StatusCompleted. A message of kind MsgStatus makes Handle fail.
type echo struct {
	env core.Env
}

var errEcho = errors.New("echo: asked to fail")

// Recover loads the store, as every protocol actor does.
func (e *echo) Recover() error {
	return e.env.Store.Load(func(core.Key, []byte) error { return nil })
}

func (e *echo) Handle(m *core.Message) error {
	if m.Kind == core.MsgStatus {
		return errEcho
	}
	var b core.Batch
	b.Put(core.Key{Space: core.SpaceMeta, ID: uint64(m.ID)}, []byte{1})
	// Staged with the batch: observed only if the batch becomes durable.
	b.Emit(&core.Event{Kind: core.EvTransition, Node: e.env.Node, Txn: m.Txn})
	if err := e.env.Store.Update(&b); err != nil {
		return err
	}
	e.env.Observer.Observe(&core.Event{Kind: core.EvIgnored, Node: e.env.Node, Txn: m.Txn})
	if m.Amount > 0 {
		e.env.Clock.Arm(core.Duration(m.Amount), core.Timer{Txn: m.Txn, Kind: core.TimerRetry})
	}
	e.env.Net.Send(&core.Message{ID: m.ID, Txn: m.Txn, Kind: core.MsgClientReply, From: e.env.Node, To: core.NodeClient})
	return nil
}

func (e *echo) Fire(t core.Timer) error {
	e.env.Net.Send(&core.Message{Txn: t.Txn, Kind: core.MsgClientReply, From: e.env.Node, To: core.NodeClient,
		Status: core.StatusCompleted})
	return nil
}

// countingStore wraps memstore, counts Updates, and fails the next n. It is
// a runtime.Fencer and logs every Fence and Load in order.
type countingStore struct {
	mu      sync.Mutex
	inner   *memstore.Store
	updates int
	ops     []int
	failN   int
	// failFences fails the next n calls of Fence.
	failFences int
	calls      []string
}

func (s *countingStore) Fence() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, "fence")
	if s.failFences > 0 {
		s.failFences--
		return errDisk
	}
	return nil
}

func (s *countingStore) log() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.calls...)
}

var errDisk = errors.New("disk on fire")

func (s *countingStore) Update(b *core.Batch) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failN > 0 {
		s.failN--
		return errDisk
	}
	s.updates++
	s.ops = append(s.ops, b.Len())
	return s.inner.Update(b)
}

func (s *countingStore) Load(v func(core.Key, []byte) error) error {
	s.mu.Lock()
	s.calls = append(s.calls, "load")
	s.mu.Unlock()
	return s.inner.Load(v)
}

func (s *countingStore) Journal(v func(uint64, []byte) error) error { return s.inner.Journal(v) }

func (s *countingStore) Prune() error { return s.inner.Prune() }

func (s *countingStore) stats() (int, []int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.updates, append([]int(nil), s.ops...)
}

// recorder is the client handler and the sink of a test runtime.
type recorder struct {
	mu       sync.Mutex
	events   []runtime.Observation
	replies  chan core.Message
	restarts chan struct{}
	eventsAt []int // number of events recorded when each reply arrived
	// discard keeps no events, for benchmarks.
	discard bool
}

func newRecorder() *recorder {
	return &recorder{replies: make(chan core.Message, 1024), restarts: make(chan struct{}, 16)}
}

func (r *recorder) Record(o *runtime.Observation) {
	if r.discard {
		return
	}
	r.mu.Lock()
	r.events = append(r.events, *o)
	r.mu.Unlock()
	if o.Event.Kind == core.EvRestart {
		r.restarts <- struct{}{}
	}
}

// awaitRestart waits until the actor has been rebuilt after a failure.
func (r *recorder) awaitRestart(t *testing.T) {
	t.Helper()
	select {
	case <-r.restarts:
	case <-time.After(testTimeout):
		t.Fatal("timed out waiting for a restart")
	}
}

func (r *recorder) Deliver(m *core.Message) {
	if !r.discard {
		r.mu.Lock()
		r.eventsAt = append(r.eventsAt, len(r.events))
		r.mu.Unlock()
	}
	r.replies <- *m
}

func (r *recorder) count(kind core.EventKind) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, o := range r.events {
		if o.Event.Kind == kind {
			n++
		}
	}
	return n
}

func (r *recorder) await(t *testing.T) core.Message {
	t.Helper()
	select {
	case m := <-r.replies:
		return m
	case <-time.After(testTimeout):
		t.Fatal("timed out waiting for a reply")
		return core.Message{}
	}
}

type harness struct {
	rt      *runtime.Runtime
	rec     *recorder
	store   *countingStore
	clock   *runtimetest.ManualTime
	builds  atomic.Int32
	cancel  context.CancelFunc
	started bool
}

func newHarness(t *testing.T, cfg runtime.Config) *harness {
	t.Helper()
	return newHarnessWith(t, cfg, nil)
}

// newHarnessWith is newHarness with a recovery hook.
func newHarnessWith(t *testing.T, cfg runtime.Config, hook runtime.RecoveryHook) *harness {
	t.Helper()
	auth, err := runtime.NewLinkAuth(testRoot)
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{rec: newRecorder(), store: &countingStore{inner: memstore.New()},
		clock: runtimetest.NewManualTime(time.Unix(1_700_000_000, 0))}
	factory := func(env core.Env) (core.Actor, error) {
		h.builds.Add(1)
		return &echo{env: env}, nil
	}
	deps := runtime.Deps{Time: h.clock, Rand: runtime.CryptoRand{}, Auth: auth, Sink: h.rec, Client: h.rec,
		Recovery: hook}
	h.rt, err = runtime.New(cfg, deps, []runtime.NodeSpec{{ID: core.NodePSP, Factory: factory, Store: h.store}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.stop)
	return h
}

func (h *harness) start() {
	ctx, cancel := context.WithCancel(context.Background())
	h.cancel = cancel
	h.started = true
	h.rt.Start(ctx)
}

func (h *harness) stop() {
	if h.started {
		h.cancel()
		h.rt.Wait()
	}
}

func (h *harness) admit(t *testing.T, m core.Message) {
	t.Helper()
	m.To = core.NodePSP
	if err := h.rt.Admit(&m); err != nil {
		t.Fatalf("admit: %v", err)
	}
}

func TestGroupCommitMergesADrainIntoOneUpdate(t *testing.T) {
	const n = 100 // more than one drain of 64
	h := newHarness(t, runtime.Config{MailboxSize: 256, AdmitLimit: 256})
	for i := 1; i <= n; i++ {
		h.admit(t, core.Message{ID: core.MsgID(i), Kind: core.MsgClientPay})
	}
	h.start()
	for range n {
		h.rec.await(t)
	}
	updates, ops := h.store.stats()
	if updates != 2 || ops[0] != runtime.DefaultMaxDrain || ops[1] != n-runtime.DefaultMaxDrain {
		t.Fatalf("updates = %d with ops %v, want 2 updates of %d and %d ops", updates, ops, runtime.DefaultMaxDrain, n-runtime.DefaultMaxDrain)
	}
}

func TestObservationsReleasedBeforeMessages(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.start()
	h.admit(t, core.Message{ID: 1, Txn: 7, Kind: core.MsgClientPay})
	h.rec.await(t)
	h.rec.mu.Lock()
	defer h.rec.mu.Unlock()
	if h.rec.eventsAt[0] < 1 {
		t.Fatal("the reply arrived before the event committed with it was recorded")
	}
	if c := h.rec.events[0].Cause.String(); c != "ClientPay from client" {
		t.Fatalf("cause = %q", c)
	}
}

func TestFailedCommitDropsEffectsAndRebuilds(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.store.failN = 1
	h.admit(t, core.Message{ID: 1, Txn: 1, Kind: core.MsgClientPay, Amount: core.Paise(time.Second)})
	h.start()
	// The first drain fails: no reply, no transition, no timer. The second
	// message arrives after the rebuild and succeeds.
	h.rec.awaitRestart(t)
	h.admit(t, core.Message{ID: 2, Txn: 2, Kind: core.MsgClientPay})
	m := h.rec.await(t)
	if m.ID != 2 {
		t.Fatalf("got reply to %d; the effects of the failed drain escaped", m.ID)
	}
	if got := h.rec.count(core.EvTransition); got != 1 {
		t.Fatalf("transitions = %d, want 1", got)
	}
	if h.rec.count(core.EvCrash) != 1 || h.rec.count(core.EvRestart) != 1 {
		t.Fatal("want one crash and one restart observation")
	}
	if h.builds.Load() != 2 {
		t.Fatalf("factory calls = %d, want 2", h.builds.Load())
	}
	if h.clock.Pending() != 0 {
		t.Fatal("a timer armed in the failed drain was scheduled")
	}
}

// TestRebuildFencesBeforeLoad checks that every recovery fences the store
// before the actor loads it, so a commit of the failed incarnation that is
// still in flight cannot land after the load, and that a failed Fence
// builds no actor.
func TestRebuildFencesBeforeLoad(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.store.failN = 1
	h.store.failFences = 1
	h.admit(t, core.Message{ID: 1, Txn: 1, Kind: core.MsgClientPay})
	h.start()
	// The first Fence fails; the retry waits for the backoff timer.
	select {
	case <-h.clock.Armed():
	case <-time.After(testTimeout):
		t.Fatal("no backoff after the failed Fence")
	}
	h.clock.AdvanceToNext()
	h.rec.awaitRestart(t)
	h.admit(t, core.Message{ID: 2, Txn: 2, Kind: core.MsgClientPay})
	h.rec.await(t)
	want := "[fence fence load fence load]"
	if got := fmt.Sprint(h.store.log()); got != want {
		t.Fatalf("storage calls = %s, want %s", got, want)
	}
	if h.builds.Load() != 2 {
		t.Fatalf("factory calls = %d, want 2", h.builds.Load())
	}
}

// TestDrainLostWithFailedStep checks that inputs taken in the same drain as
// a failing step are lost together, like messages lost in a crash.
func TestDrainLostWithFailedStep(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.admit(t, core.Message{ID: 1, Kind: core.MsgClientPay})
	h.admit(t, core.Message{ID: 2, Kind: core.MsgStatus})
	h.start()
	h.rec.awaitRestart(t)
	h.admit(t, core.Message{ID: 3, Kind: core.MsgClientPay})
	if m := h.rec.await(t); m.ID != 3 {
		t.Fatalf("reply to %d escaped a failed drain", m.ID)
	}
	if updates, _ := h.store.stats(); updates != 1 {
		t.Fatalf("updates = %d, want 1", updates)
	}
}

func TestHandleErrorRebuildsActor(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.start()
	h.admit(t, core.Message{ID: 1, Kind: core.MsgStatus})
	h.rec.awaitRestart(t)
	h.admit(t, core.Message{ID: 2, Kind: core.MsgClientPay})
	if m := h.rec.await(t); m.ID != 2 {
		t.Fatalf("reply to %d", m.ID)
	}
	if h.builds.Load() < 2 {
		t.Fatal("actor was not rebuilt after Handle failed")
	}
}

func TestTimerFiresThroughMailbox(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.start()
	h.admit(t, core.Message{ID: 1, Txn: 9, Kind: core.MsgClientPay, Amount: core.Paise(time.Second)})
	h.rec.await(t)
	select {
	case <-h.clock.Armed():
	case <-time.After(testTimeout):
		t.Fatal("timer never armed")
	}
	if h.clock.Pending() != 1 {
		t.Fatalf("pending timers = %d, want 1", h.clock.Pending())
	}
	h.clock.Advance(time.Second)
	m := h.rec.await(t)
	if m.Txn != 9 || m.Status != core.StatusCompleted {
		t.Fatalf("timer reply = %+v", m)
	}
}

func TestTimersOfACrashedActorAreDiscarded(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	h.start()
	h.admit(t, core.Message{ID: 1, Txn: 9, Kind: core.MsgClientPay, Amount: core.Paise(time.Second)})
	h.rec.await(t)
	<-h.clock.Armed()
	h.admit(t, core.Message{ID: 2, Kind: core.MsgStatus}) // crash and rebuild
	h.rec.awaitRestart(t)
	h.admit(t, core.Message{ID: 3, Kind: core.MsgClientPay})
	h.rec.await(t)
	h.clock.Advance(time.Second)
	h.admit(t, core.Message{ID: 4, Kind: core.MsgClientPay})
	if m := h.rec.await(t); m.ID != 4 {
		t.Fatalf("a timer armed before the crash fired: %+v", m)
	}
}

func TestAdmitRefusesWhenMailboxAtLimit(t *testing.T) {
	h := newHarness(t, runtime.Config{MailboxSize: 4, AdmitLimit: 2})
	for i := range 2 {
		h.admit(t, core.Message{ID: core.MsgID(i + 1), Kind: core.MsgClientPay})
	}
	err := h.rt.Admit(&core.Message{ID: 3, Kind: core.MsgClientPay, To: core.NodePSP})
	if !errors.Is(err, runtime.ErrOverloaded) {
		t.Fatalf("Admit = %v, want ErrOverloaded", err)
	}
	if err := h.rt.Admit(&core.Message{To: 9}); !errors.Is(err, runtime.ErrNoRoute) {
		t.Fatalf("Admit to a missing node = %v", err)
	}
}

// hookLog is a recovery hook that logs each call and fails the first
// failN of them.
type hookLog struct {
	mu    sync.Mutex
	calls []string
	failN int
	store core.Storage
}

func (l *hookLog) Recovered(_ context.Context, node core.NodeID, store core.Storage, actor core.Actor) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if store != l.store || actor == nil {
		return fmt.Errorf("hook called with store %v and actor %v", store, actor)
	}
	l.calls = append(l.calls, node.String())
	if l.failN > 0 {
		l.failN--
		return errDisk
	}
	return nil
}

func (l *hookLog) count() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.calls)
}

// TestRecoveryHookRunsAfterEveryRecovery checks that the hook sees the
// actor's storage after the first recovery and after a rebuild, that a
// failing hook fails the recovery, which is retried, and that no input is
// handled before the hook has succeeded.
func TestRecoveryHookRunsAfterEveryRecovery(t *testing.T) {
	hook := &hookLog{failN: 1}
	h := newHarnessWith(t, runtime.Config{}, hook)
	hook.store = h.store
	h.admit(t, core.Message{ID: 1, Txn: 1, Kind: core.MsgClientPay})
	h.start()
	select {
	case <-h.clock.Armed():
	case <-time.After(testTimeout):
		t.Fatal("no backoff after the failed hook")
	}
	if h.rec.count(core.EvTransition) != 0 {
		t.Fatal("an input was handled before the hook succeeded")
	}
	h.clock.AdvanceToNext()
	h.rec.await(t)
	h.store.mu.Lock()
	h.store.failN = 1
	h.store.mu.Unlock()
	h.admit(t, core.Message{ID: 2, Txn: 2, Kind: core.MsgClientPay})
	h.rec.awaitRestart(t)
	if got := hook.count(); got != 3 {
		t.Fatalf("hook calls = %d, want 3: the failed one, the retry, and the rebuild", got)
	}
}

func TestReadyAfterRecover(t *testing.T) {
	h := newHarness(t, runtime.Config{})
	if h.rt.Ready() {
		t.Fatal("ready before start")
	}
	h.start()
	h.admit(t, core.Message{ID: 1, Kind: core.MsgClientPay})
	h.rec.await(t)
	if !h.rt.Ready() {
		t.Fatal("not ready after processing")
	}
}

func TestNewRejectsBadConfig(t *testing.T) {
	auth, _ := runtime.NewLinkAuth(testRoot)
	deps := runtime.Deps{Time: runtime.SystemTime{}, Rand: runtime.CryptoRand{}, Auth: auth}
	f := func(core.Env) (core.Actor, error) { return &echo{}, nil }
	cases := map[string][]runtime.NodeSpec{
		"client node": {{ID: core.NodeClient, Factory: f, Store: memstore.New()}},
		"no store":    {{ID: core.NodePSP, Factory: f}},
		"duplicate":   {{ID: 1, Factory: f, Store: memstore.New()}, {ID: 1, Factory: f, Store: memstore.New()}},
	}
	for name, specs := range cases {
		if _, err := runtime.New(runtime.Config{}, deps, specs); !errors.Is(err, runtime.ErrConfig) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	if _, err := runtime.New(runtime.Config{}, runtime.Deps{}, nil); !errors.Is(err, runtime.ErrConfig) {
		t.Errorf("missing deps: err = %v", err)
	}
}
