package core

import "encoding/binary"

// Space partitions an actor's key space. Values are stored on disk; do not
// renumber.
type Space uint8

// Key spaces.
const (
	SpaceMeta    Space = 1 // counters and singletons
	SpaceAccount Space = 2 // ledger account balances, ID = AccountID
	SpaceTxn     Space = 3 // per-transaction protocol state, ID = TxnID
	SpaceInbox   Space = 4 // recorded result of an applied request, ID = MsgID
	SpaceOutbox  Space = 5 // unanswered outbound request, ID = TxnID
	SpaceIdem    Space = 6 // PSP idempotency records, ID = IdemKey
)

// Key addresses one value in an actor's storage. Keys sort by (Space, ID).
type Key struct {
	ID    uint64
	Space Space
}

// KeySize is the size of an encoded Key.
const KeySize = 9

// AppendKey appends the big-endian, order-preserving encoding of k.
func (k Key) AppendKey(dst []byte) []byte {
	dst = append(dst, byte(k.Space))
	return binary.BigEndian.AppendUint64(dst, k.ID)
}

// Less orders keys by (Space, ID).
func (k Key) Less(o Key) bool {
	if k.Space != o.Space {
		return k.Space < o.Space
	}
	return k.ID < o.ID
}

// OpKind is the kind of a batch operation.
type OpKind uint8

// Batch operation kinds.
const (
	OpPut    OpKind = 1
	OpDelete OpKind = 2
	// OpAppend appends a record to the actor's append-only journal.
	OpAppend OpKind = 3
)

// Op is one operation of a Batch, as returned by Batch.Op.
type Op struct {
	Key   Key
	Value []byte
	Kind  OpKind
}

// Batch is the transaction type of Storage: a list of operations applied
// atomically by Storage.Update. A Batch is reusable after Reset and does not
// allocate once its buffers have grown to the working-set size.
type Batch struct {
	ops    []batchOp
	buf    []byte
	events []Event
}

// batchOp stores its value as an offset into buf, so growing buf never
// invalidates earlier operations.
type batchOp struct {
	key  Key
	off  int
	n    int
	kind OpKind
}

// Reset empties the batch, keeping its buffers.
func (b *Batch) Reset() {
	b.ops = b.ops[:0]
	b.buf = b.buf[:0]
	b.events = b.events[:0]
}

// Emit stages a copy of e to be observed if and only if this batch becomes
// durable. Actors report postings and transitions this way rather than by
// calling their Observer after Update, because a commit can become durable
// even though Update returns ErrCrashed (the node crashed after the write).
// Staged events are not written to storage.
func (b *Batch) Emit(e *Event) { b.events = append(b.events, *e) }

// Publish delivers the staged events to o in order. Environments call it
// exactly once for every batch that became durable.
func (b *Batch) Publish(o Observer) {
	for i := range b.events {
		o.Observe(&b.events[i])
	}
}

// NumEvents returns the number of staged events.
func (b *Batch) NumEvents() int { return len(b.events) }

// Put sets key k to a copy of v.
func (b *Batch) Put(k Key, v []byte) { b.add(OpPut, k, v) }

// Delete removes key k.
func (b *Batch) Delete(k Key) { b.add(OpDelete, k, nil) }

// Append adds a copy of rec to the end of the journal. Journal records are
// never updated or deleted.
func (b *Batch) Append(rec []byte) { b.add(OpAppend, Key{}, rec) }

// Len returns the number of operations.
func (b *Batch) Len() int { return len(b.ops) }

// Op returns the i-th operation. Its Value aliases the batch buffer and is
// valid until the next Put, Delete, Append, or Reset.
func (b *Batch) Op(i int) Op {
	o := b.ops[i]
	return Op{Kind: o.kind, Key: o.key, Value: b.buf[o.off : o.off+o.n : o.off+o.n]}
}

func (b *Batch) add(kind OpKind, k Key, v []byte) {
	off := len(b.buf)
	b.buf = append(b.buf, v...)
	b.ops = append(b.ops, batchOp{kind: kind, key: k, off: off, n: len(v)})
}

// Storage is an actor's durable state. Each actor owns exactly one Storage and
// is its only writer.
//
// Contract (verified by internal/storagetest for every implementation):
//   - Update applies all operations of the batch or none. When it returns
//     nil the batch is durable. When it returns an error, the batch may or may
//     not have been applied only if the error is ErrCrashed; the actor must
//     then be discarded and rebuilt through Recover, which observes whichever
//     outcome is durable.
//   - A batch written before Recover must never become durable after
//     Recover returns. An Update whose outcome is unknown (ErrCrashed) may
//     still complete later, as a statement on a lost database connection
//     does; the store must fence it, so that once the rebuilt actor has read
//     the durable state, no older write can change it
//     (docs/adr/0015-fence-writes-across-recovery.md).
//   - Load visits every live key in ascending (Space, ID) order.
//   - Journal visits every appended record in append order, numbered from 1.
//   - Prune changes nothing that Load or Journal visit. It gives back what
//     the store still holds for keys that were deleted or overwritten, so
//     that the store's size and the cost of the next Load depend only on
//     the live keys and the journal. Journal records are never pruned.
//     Actors call it after a batch that pruned settled records
//     (docs/adr/0023-prune-settled-records.md).
//
// Events staged with Batch.Emit must reach the actor's Observer if and only
// if the batch became durable. A store that knows the outcome of a crashed
// commit (the simulator's) publishes them itself. The production runtime
// runs every actor through group commit (internal/groupcommit), which
// stages the events with the group's other observations and releases them
// only after the group's write returns nil. An environment that does
// neither wraps its store with Publishing.
type Storage interface {
	Update(b *Batch) error
	Load(visit func(k Key, v []byte) error) error
	Journal(visit func(seq uint64, rec []byte) error) error
	Prune() error
}

// Publishing wraps s so that every batch's staged events are published to o
// when Update returns nil, for an environment whose store cannot report
// that a failed commit became durable anyway and that does not use group
// commit. Tests use it to drive group commit over a plain store.
func Publishing(s Storage, o Observer) Storage { return publishing{Storage: s, obs: o} }

type publishing struct {
	Storage
	obs Observer
}

// Update commits b and publishes its events on success.
func (p publishing) Update(b *Batch) error {
	if err := p.Storage.Update(b); err != nil {
		return err
	}
	b.Publish(p.obs)
	return nil
}
