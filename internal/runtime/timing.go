package runtime

import (
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Role groups the nodes of a deployment for stage timings.
type Role uint8

// Roles, in the order a payment first reaches them.
const (
	RolePSP Role = iota
	RoleSwitch
	RoleBank
	// RoleCount is the number of roles.
	RoleCount
)

// String names the role.
func (r Role) String() string {
	switch r {
	case RolePSP:
		return "psp"
	case RoleSwitch:
		return "switch"
	case RoleBank:
		return "bank"
	case RoleCount:
	}
	return "unknown"
}

// RoleOf returns the role of node.
func RoleOf(node core.NodeID) Role {
	if node == core.NodePSP {
		return RolePSP
	}
	if node == core.NodeSwitch {
		return RoleSwitch
	}
	return RoleBank
}

// Stages is where one payment spent its time inside the actors. Durations
// are measured with the monotonic wall clock, whatever the runtime's
// Timebase, so they describe real elapsed time.
type Stages struct {
	// Queue is the time messages about the payment waited in each role's
	// mailboxes before the drain that handled them started.
	Queue [RoleCount]time.Duration
	// Commit is the time each role spent in durable commits that held a
	// step of the payment, from the start of the merged Update to its end.
	Commit [RoleCount]time.Duration
	// Each lists the duration of every such commit, in order.
	Each []time.Duration
	// SwitchCommitted is when the switch's last durable commit holding a
	// step of the payment ended, up to the commit that decided its
	// outcome. On the happy path that is the deciding commit:
	// CREDIT_POSTED for a completed payment, the terminal state otherwise.
	SwitchCommitted time.Time
	// decided is set by the switch's deciding commit. After it only the
	// PSP's commits are counted: the API's response waits for the PSP to
	// hold the outcome, while the bank's DebitCommit and the switch's
	// COMPLETED commit run alongside and do not delay it.
	decided bool
}

// Commits returns the number of durable commits that held a step of the
// payment on the path to its response: every commit up to the switch's
// deciding commit, and the PSP's commits after it. Actors run them one
// after another along the payment's path, so on the happy path it is the
// number of sequential actor commits.
func (s *Stages) Commits() int { return len(s.Each) }

// maxCommitsKept bounds Stages.Each: a payment that retries for a long time
// keeps only its first commits.
const maxCommitsKept = 64

// Timings collects Stages per transaction for the API to report. It holds
// at most limit transactions and forgets the oldest first. It is safe for
// concurrent use.
type Timings struct {
	mu     sync.Mutex
	limit  int
	stages map[core.TxnID]*Stages
	order  []core.TxnID
}

// NewTimings returns a Timings holding at most limit transactions.
func NewTimings(limit int) *Timings {
	return &Timings{limit: max(1, limit), stages: map[core.TxnID]*Stages{}}
}

// Take returns the stages of txn and forgets them.
func (t *Timings) Take(txn core.TxnID) (Stages, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	s, ok := t.stages[txn]
	if !ok {
		return Stages{}, false
	}
	delete(t.stages, txn)
	return *s, true
}

// drainStage is one transaction's part of a drain.
type drainStage struct {
	txn   core.TxnID
	queue time.Duration
}

// recordQueue adds one drain's mailbox waits for role.
func (t *Timings) recordQueue(role Role, parts []drainStage) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, p := range parts {
		if s := t.entry(p.txn); !s.decided || role == RolePSP {
			s.Queue[role] += p.queue
		}
	}
}

// recordCommit adds one drain's durable commit for role, which took commit
// and ended at end, to every transaction the drain touched, and marks the
// transactions in decided, whose outcome the commit decided. A bank or
// switch commit of an already decided transaction is not counted.
func (t *Timings) recordCommit(role Role, parts []drainStage, commit time.Duration, end time.Time, decided []core.TxnID) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, p := range parts {
		s := t.entry(p.txn)
		if s.decided && role != RolePSP {
			continue
		}
		s.Commit[role] += commit
		if len(s.Each) < maxCommitsKept {
			s.Each = append(s.Each, commit)
		}
		if role == RoleSwitch {
			s.SwitchCommitted = end
		}
	}
	for _, txn := range decided {
		t.entry(txn).decided = true
	}
}

// entry returns the stages of txn, creating them and evicting the oldest
// beyond the limit. The caller holds t.mu.
func (t *Timings) entry(txn core.TxnID) *Stages {
	if s, ok := t.stages[txn]; ok {
		return s
	}
	s := &Stages{}
	t.stages[txn] = s
	t.order = append(t.order, txn)
	for len(t.order) > t.limit {
		delete(t.stages, t.order[0])
		t.order = t.order[1:]
	}
	return s
}
