package psp_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

const window = 10 * core.Second

func (f *fixture) at(s int64) { f.rig.Clock.T = core.Time(s * int64(core.Second)) }

func (f *fixture) prune() []core.Event {
	f.t.Helper()
	if err := f.p.Fire(core.Timer{Kind: core.TimerPrune}); err != nil {
		f.t.Fatal(err)
	}
	var out []core.Event
	for _, e := range f.rig.Obs.Take() {
		if e.Kind == core.EvPrune {
			out = append(out, e)
		}
	}
	return out
}

// TestPSPPrunesTerminalRecords checks that a terminal record is pruned once
// no message about it has arrived for the window, and that its key is then
// forgotten: a ClientPay with it starts a new transaction, which is why the
// window must outlast every client retry.
func TestPSPPrunesTerminalRecords(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.Config.Retention = window
	f.restart()
	f.drive(core.PSPCompleted)
	f.at(6)
	f.apply(inSame)
	f.at(10)
	if p := f.prune(); len(p) != 0 {
		t.Fatalf("pruned %+v 4 s after a ClientPay", p)
	}
	f.at(16)
	p := f.prune()
	if len(p) != 1 || p[0].Txn != txn || core.PSPState(p[0].StateTo) != core.PSPCompleted {
		t.Fatalf("prune events %+v", p)
	}
	f.restart()
	if f.state() != core.PSPNone {
		t.Fatalf("the pruned record is %s after a restart", f.state())
	}
	f.apply(inSame)
	var newTxn core.TxnID
	f.p.Requests(func(_ core.IdemKey, _ core.Fingerprint, id core.TxnID, _ core.PSPState) { newTxn = id })
	if f.state() != core.PSPSubmitted || newTxn == txn {
		t.Fatalf("a ClientPay after the prune left %s with txn %d", f.state(), newTxn)
	}
}
