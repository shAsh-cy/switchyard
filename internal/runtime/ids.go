package runtime

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TxnID layout: a 24-bit epoch above a 32-bit sequence, 56 bits in all.
// core.MsgIDFor shifts a TxnID left by 8 bits, so a TxnID must fit in 56.
const (
	seqBits   = 32
	epochBits = 24
	maxSeq    = 1<<seqBits - 1
	// MaxEpoch is the largest epoch an EpochSource may return.
	MaxEpoch = 1<<epochBits - 1
)

// ErrEpochRange reports an epoch outside 1..MaxEpoch.
var ErrEpochRange = errors.New("runtime: epoch out of range")

// EpochSource durably hands out increasing epochs. Every call returns an
// epoch never returned before, including across process restarts, so that
// transaction IDs built from it are never reused.
type EpochSource interface {
	NextEpoch(ctx context.Context) (uint32, error)
}

// IDs is a core.IDSource. A TxnID is an epoch from an EpochSource followed by
// a sequence number within the epoch. A new epoch is taken at start and
// whenever the sequence is exhausted.
type IDs struct {
	mu     sync.Mutex
	ctx    context.Context
	epochs EpochSource
	retry  time.Duration
	epoch  uint64
	seq    uint64
}

// NewIDs takes a first epoch from src. ctx bounds every later epoch request;
// retry is the pause between failed requests for a new epoch.
func NewIDs(ctx context.Context, src EpochSource, retry time.Duration) (*IDs, error) {
	ids := &IDs{ctx: ctx, epochs: src, retry: retry}
	if err := ids.refill(); err != nil {
		return nil, err
	}
	return ids, nil
}

func (ids *IDs) refill() error {
	e, err := ids.epochs.NextEpoch(ids.ctx)
	if err != nil {
		return fmt.Errorf("runtime: next epoch: %w", err)
	}
	if e == 0 || e > MaxEpoch {
		return fmt.Errorf("%w: %d", ErrEpochRange, e)
	}
	ids.epoch, ids.seq = uint64(e), 0
	return nil
}

// NextTxn returns a new transaction ID. When the sequence of the current
// epoch is exhausted (after 2^32-1 IDs) it blocks until the EpochSource
// grants a new epoch, because returning any ID before that could reuse one.
// It returns 0 only if the context given to NewIDs ends first, which happens
// during shutdown.
func (ids *IDs) NextTxn() core.TxnID {
	ids.mu.Lock()
	defer ids.mu.Unlock()
	for ids.seq >= maxSeq {
		if ids.refill() == nil {
			break
		}
		select {
		case <-ids.ctx.Done():
			return 0
		case <-time.After(ids.retry):
		}
	}
	ids.seq++
	return core.TxnID(ids.epoch<<seqBits | ids.seq)
}

// MemoryEpochs is an EpochSource for processes without durable storage. It
// is unique within one process only.
type MemoryEpochs struct {
	mu   sync.Mutex
	last uint32
}

// NextEpoch returns the next epoch.
func (m *MemoryEpochs) NextEpoch(context.Context) (uint32, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.last >= MaxEpoch {
		return 0, ErrEpochRange
	}
	m.last++
	return m.last, nil
}
