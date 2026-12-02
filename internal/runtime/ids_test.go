package runtime_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

func TestIDsNeverRepeatAcrossRestarts(t *testing.T) {
	epochs := &runtime.MemoryEpochs{} // stands in for the durable epoch table
	seen := map[core.TxnID]bool{}
	for restart := range 3 {
		ids, err := runtime.NewIDs(context.Background(), epochs, time.Millisecond)
		if err != nil {
			t.Fatal(err)
		}
		for range 1000 {
			id := ids.NextTxn()
			if id == 0 || seen[id] {
				t.Fatalf("restart %d: id %d reused or zero", restart, id)
			}
			if core.MsgIDFor(id, core.StepStatus).Txn() != id {
				t.Fatalf("id %d does not survive MsgIDFor", id)
			}
			seen[id] = true
		}
	}
}

type fixedEpoch struct {
	e   uint32
	err error
}

func (f fixedEpoch) NextEpoch(context.Context) (uint32, error) { return f.e, f.err }

func TestNewIDsRejectsBadEpochs(t *testing.T) {
	errDown := errors.New("database down")
	cases := map[string]struct {
		src  runtime.EpochSource
		want error
	}{
		"zero":       {fixedEpoch{e: 0}, runtime.ErrEpochRange},
		"too large":  {fixedEpoch{e: runtime.MaxEpoch + 1}, runtime.ErrEpochRange},
		"store down": {fixedEpoch{err: errDown}, errDown},
	}
	for name, c := range cases {
		if _, err := runtime.NewIDs(context.Background(), c.src, time.Millisecond); !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", name, err, c.want)
		}
	}
}
