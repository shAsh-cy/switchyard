package sim

import (
	"errors"
	"fmt"
	"slices"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// ErrRecoveryMismatch reports a node whose state rebuilt from its storage
// differs from the state its live actor holds in memory: a step changed
// memory but left part of the change out of its batch, or the reverse.
var ErrRecoveryMismatch = errors.New("sim: recovered state differs from the live state")

// errRecheckWrite reports a Recover that tried to write during the
// recovery check.
var errRecheckWrite = errors.New("sim: recovery check: Recover wrote to storage")

// recheck builds a second actor for every protocol node from that node's
// durable storage and requires its views to equal the live actor's. The
// second actor runs in a sealed environment: it cannot write, send, observe,
// arm timers, or draw from the run's streams, so the check leaves the trace
// and the state hash unchanged.
func (s *engine) recheck() error {
	for i := 1; i < s.nNodes; i++ {
		n := &s.nodes[i]
		shadow, err := n.factory(s.sealedEnv(n))
		if err != nil {
			return fmt.Errorf("sim: recovery check of %s: %w", n.id, err)
		}
		if err := shadow.Recover(); err != nil {
			return fmt.Errorf("sim: recovery check of %s: %w", n.id, err)
		}
		live, recovered := viewWords(n.actor), viewWords(shadow)
		if !slices.Equal(live, recovered) {
			return fmt.Errorf("%s: %d words live, %d recovered, first difference at word %d: %w",
				n.id, len(live), len(recovered), firstDifference(live, recovered), ErrRecoveryMismatch)
		}
	}
	return nil
}

// sealedEnv is node n's environment for the recovery check.
func (s *engine) sealedEnv(n *node) core.Env {
	env := s.env(n)
	env.Clock = sealedClock{now: n.clock.Now()}
	env.Rand = &Rand{}
	env.Net = sealed{}
	env.Store = readOnly{n.storage()}
	env.Observer = sealed{}
	ids := s.ids
	env.IDs = &ids
	return env
}

// sealed discards messages and events.
type sealed struct{}

// Send implements core.Network.
func (sealed) Send(*core.Message) {}

// Observe implements core.Observer.
func (sealed) Observe(*core.Event) {}

// sealedClock reads a fixed time and never fires.
type sealedClock struct{ now core.Time }

// Now implements core.Clock.
func (c sealedClock) Now() core.Time { return c.now }

// Arm implements core.Clock.
func (sealedClock) Arm(core.Duration, core.Timer) {}

// readOnly refuses every write.
type readOnly struct{ core.Storage }

// Update implements core.Storage.
func (readOnly) Update(*core.Batch) error { return errRecheckWrite }

// Prune implements core.Storage.
func (readOnly) Prune() error { return errRecheckWrite }

// viewWords flattens every view a implements into words, in the views'
// own order, so that two actors can be compared.
func viewWords(a core.Actor) []uint64 {
	var w []uint64
	if v, ok := a.(core.BankView); ok {
		v.Balances(func(id core.AccountID, b core.Paise) { w = append(w, uint64(id), uint64(b)) })
		v.Txns(func(t core.TxnID, d core.DebitState, c core.CreditState, amount core.Paise) {
			// A request decided without a state change can leave an
			// empty record in memory that no batch stores. It holds no
			// state, so it is not compared.
			if d == core.DebitNone && c == core.CreditNone {
				return
			}
			w = append(w, uint64(t), uint64(d), uint64(c), uint64(amount))
		})
	}
	if v, ok := a.(core.SwitchView); ok {
		v.Txns(func(t core.TxnID, st core.SwitchState) { w = append(w, uint64(t), uint64(st)) })
	}
	if v, ok := a.(core.PSPView); ok {
		v.Requests(func(k core.IdemKey, fp core.Fingerprint, t core.TxnID, st core.PSPState) {
			w = append(w, uint64(k), uint64(fp), uint64(t), uint64(st))
		})
	}
	return w
}

// firstDifference returns the first index at which a and b differ.
func firstDifference(a, b []uint64) int {
	for i := range min(len(a), len(b)) {
		if a[i] != b[i] {
			return i
		}
	}
	return min(len(a), len(b))
}
