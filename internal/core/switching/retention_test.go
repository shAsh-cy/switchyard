package switching_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

const window = 10 * core.Second

func (f *fixture) at(s int64) { f.rig.Clock.T = core.Time(s * int64(core.Second)) }

func (f *fixture) prune() []core.Event {
	f.t.Helper()
	if err := f.s.Fire(core.Timer{Kind: core.TimerPrune}); err != nil {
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

// TestSwitchPrunesTerminalRecords checks that a terminal transaction is
// pruned once no message about it has arrived for the window, that a
// transaction in flight is kept, and that a pruned transaction is unknown
// afterwards, which is why the window must outlast the PSP's polling.
func TestSwitchPrunesTerminalRecords(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.Config.Retention = window
	f.restart()
	f.drive(core.SwitchReversed)
	other := pay()
	other.Txn, other.ID = txn+1, core.MsgIDFor(txn+1, core.StepPay)
	f.apply(input{name: "Pay of another txn", msg: other})
	f.at(6)
	f.apply(input{name: "Status", msg: status()})
	f.at(10)
	if p := f.prune(); len(p) != 0 {
		t.Fatalf("pruned %+v 4 s after a Status", p)
	}
	f.at(16)
	p := f.prune()
	if len(p) != 1 || p[0].Txn != txn || core.SwitchState(p[0].StateTo) != core.SwitchReversed {
		t.Fatalf("prune events %+v", p)
	}
	f.at(100)
	if p := f.prune(); len(p) != 0 || f.state() != core.SwitchNone {
		t.Fatalf("pruned %+v; txn %d is %s", p, txn, f.state())
	}
	f.restart()
	f.rig.Net.Take()
	f.apply(input{name: "Status", msg: status()})
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Status != core.StatusUnknown {
		t.Fatalf("Status of a pruned txn answered %+v, want UNKNOWN", sent)
	}
}
