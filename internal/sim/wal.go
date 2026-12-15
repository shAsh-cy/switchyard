package sim

import (
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"slices"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// WAL record layout. Every Update batch is one record:
//
//	header   4 bytes payload length, 4 bytes CRC-32C of the payload
//	payload  operations, each: kind (1), space (1), id (8), value length (4), value
//
// All integers are little-endian.
const (
	walHeaderSize = 8
	walOpHeader   = 14
	walCRCOffset  = 4
	walSpaceOff   = 1
	walIDOff      = 2
	walLenOff     = 10
)

var walTable = crc32.MakeTable(crc32.Castagnoli)

// crashMode is how a storage fault interrupts an Update.
type crashMode uint8

// Storage crash modes.
const (
	crashNone crashMode = iota
	// crashBefore: the node dies before the write; nothing is durable.
	crashBefore
	// crashTorn: a strict prefix of the record reaches the log.
	crashTorn
	// crashAfter: the record is durable but the node dies before Update
	// returns.
	crashAfter
	// crashLate: Update reports a crash with nothing durable yet, but the
	// write is still on its way, like a statement on a lost database
	// connection that the server finishes later. The record lands when the
	// simulator calls land, possibly after the node has recovered.
	crashLate
)

// walFault is one storage fault decision.
type walFault struct {
	mode crashMode
	keep int // bytes of the record that reach the log for crashTorn
}

// walFaults decides whether an Update crashes. recordLen is the size of the
// encoded record.
type walFaults interface {
	draw(recordLen int) walFault
}

// span locates a journal record inside the log.
type span struct {
	off int
	n   int
}

// walStore is the simulator's core.Storage: an in-memory byte log of
// checksummed records, one per Update, with a materialised view that points
// into the log. Values are never copied out of the log, so a steady-state
// Update allocates only when the log or the view outgrows its capacity.
type walStore struct {
	log []byte
	// index maps each live key to its value in the log. keys lists every key
	// inserted since the last Load, possibly with deleted or repeated
	// entries; Load sorts and compacts it. A sorted slice with binary
	// insertion was quadratic when keys arrive out of order.
	index   map[core.Key]span
	keys    []core.Key
	sorted  bool // keys is sorted, compact, and exactly the live keys
	journal []span
	faults  walFaults     // nil: no faults
	obs     core.Observer // receives a batch's staged events once it is durable
	mut     mutation.Set
	dead    bool      // crashed; Update fails until recover
	crash   crashMode // last crash, consumed by takeCrash
	// late holds the records of crashLate writes that have not landed, in
	// write order.
	late []lateRecord
	// gen is the store's generation, incremented by every recover. A late
	// write from an earlier generation is fenced: it never lands
	// (docs/adr/0015-fence-writes-across-recovery.md).
	gen uint64
}

// lateRecord is a write that is still on its way to the log.
type lateRecord struct {
	rec    []byte
	events []core.Event
	gen    uint64 // the store's generation when the write was made
}

// eventBuffer collects a batch's staged events.
type eventBuffer struct{ events []core.Event }

// Observe implements core.Observer.
func (b *eventBuffer) Observe(e *core.Event) { b.events = append(b.events, *e) }

// newWALStore returns an empty store. faults may be nil.
// obs receives the staged events of every batch that becomes durable,
// including a batch that is durable although Update returns ErrCrashed.
func newWALStore(faults walFaults, mut mutation.Set, obs core.Observer) *walStore {
	return &walStore{faults: faults, mut: mut, obs: obs}
}

// Update implements core.Storage.
func (s *walStore) Update(b *core.Batch) error {
	if s.dead {
		return core.ErrCrashed
	}
	if b.Len() == 0 {
		return nil
	}
	start := len(s.log)
	s.encode(b)
	f := walFault{}
	if s.faults != nil {
		f = s.faults.draw(len(s.log) - start)
	}
	switch f.mode {
	case crashNone:
		if err := s.apply(start); err != nil {
			return err
		}
		s.publish(b)
		return nil
	case crashBefore:
		s.log = s.log[:start]
	case crashTorn:
		s.log = s.log[:start+f.keep]
	case crashAfter:
		if err := s.apply(start); err != nil {
			return err
		}
		s.publish(b)
	case crashLate:
		s.hold(b, start)
	}
	s.dead = true
	s.crash = f.mode
	return core.ErrCrashed
}

// hold moves the record at start out of the log into late, with b's staged
// events, which are published if and when it lands.
func (s *walStore) hold(b *core.Batch, start int) {
	var evs eventBuffer
	b.Publish(&evs)
	s.late = append(s.late, lateRecord{rec: slices.Clone(s.log[start:]), events: evs.events, gen: s.gen})
	s.log = s.log[:start]
}

// land makes the oldest held late write durable: its record is appended to
// the log and applied, and its events are published. A write made before
// the latest recover is discarded instead, because a batch written before
// Recover must never become durable after Recover returns. Mutation M13
// removes that fence here. land reports false if no write was held or the
// write was fenced.
func (s *walStore) land() (bool, error) {
	if len(s.late) == 0 {
		return false, nil
	}
	r := s.late[0]
	s.late = s.late[1:]
	if !s.mut.Has(mutation.M13) {
		if r.gen != s.gen {
			return false, nil
		}
	}
	start := len(s.log)
	s.log = append(s.log, r.rec...)
	if err := s.apply(start); err != nil {
		return true, err
	}
	if s.obs != nil {
		for i := range r.events {
			s.obs.Observe(&r.events[i])
		}
	}
	return true, nil
}

// publish delivers b's staged events, if the store has an observer.
func (s *walStore) publish(b *core.Batch) {
	if s.obs != nil {
		b.Publish(s.obs)
	}
}

// encode appends the record for b to the log.
func (s *walStore) encode(b *core.Batch) {
	start := len(s.log)
	s.log = binary.LittleEndian.AppendUint64(s.log, 0) // header, sealed below
	for i := range b.Len() {
		op := b.Op(i)
		s.log = appendOp(s.log, op.Kind, op.Key, op.Value)
	}
	s.seal(start, len(s.log)-start-walHeaderSize)
}

// appendOp appends the encoding of one operation to dst.
func appendOp(dst []byte, kind core.OpKind, k core.Key, v []byte) []byte {
	dst = append(dst, byte(kind), byte(k.Space))
	dst = binary.LittleEndian.AppendUint64(dst, k.ID)
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(v)))
	return append(dst, v...)
}

// pruneSlack is how many times the size of its compacted form the log
// may reach before Prune rewrites it.
const pruneSlack = 2

// Prune implements core.Storage. It compacts the log into a single record
// that puts every live key and appends every journal record in order, so
// that deleted and overwritten values no longer take space and the next
// recovery replays only the live state. It does so only once the log is
// at least pruneSlack times its compacted size: a sweep that deletes a few
// records among many live ones would otherwise copy every live byte, and
// the log stays below pruneSlack times its live size after every Prune.
// Late writes still on their way are held outside the log and are not
// affected. Prune is atomic: the simulator injects no fault into it, as a
// real log would write the compacted file beside the old one and switch
// to it in one rename.
func (s *walStore) Prune() error {
	if s.dead {
		return core.ErrCrashed
	}
	s.compact()
	if len(s.log) < pruneSlack*s.liveSize() {
		return nil
	}
	old := s.log
	s.log = make([]byte, 0, s.liveSize())
	if len(s.keys) > 0 || len(s.journal) > 0 {
		s.log = binary.LittleEndian.AppendUint64(s.log, 0)
		for _, k := range s.keys {
			e := s.index[k]
			s.log = appendOp(s.log, core.OpPut, k, old[e.off:e.off+e.n])
		}
		for _, j := range s.journal {
			s.log = appendOp(s.log, core.OpAppend, core.Key{}, old[j.off:j.off+j.n])
		}
		s.seal(0, len(s.log)-walHeaderSize)
	}
	clear(s.index)
	s.keys = s.keys[:0]
	s.sorted = true
	s.journal = s.journal[:0]
	if len(s.log) == 0 {
		return nil
	}
	return s.apply(0)
}

// liveSize returns the size of the compacted log.
func (s *walStore) liveSize() int {
	n := walHeaderSize
	for _, k := range s.keys {
		n += walOpHeader + s.index[k].n
	}
	for _, j := range s.journal {
		n += walOpHeader + j.n
	}
	return n
}

// seal writes the header of the record at start with an n-byte payload.
func (s *walStore) seal(start, n int) {
	payload := s.log[start+walHeaderSize : start+walHeaderSize+n]
	binary.LittleEndian.PutUint32(s.log[start:], uint32(n))
	binary.LittleEndian.PutUint32(s.log[start+walCRCOffset:], crc32.Checksum(payload, walTable))
}

// apply applies the complete, verified record at start to the view.
func (s *walStore) apply(start int) error {
	n := int(binary.LittleEndian.Uint32(s.log[start:]))
	return s.applyOps(start+walHeaderSize, start+walHeaderSize+n)
}

// applyOps applies the operations in log[from:to], which must hold only
// whole operations.
func (s *walStore) applyOps(from, to int) error {
	for pos := from; pos < to; {
		next, ok := s.parseOp(pos, to)
		if !ok {
			return fmt.Errorf("wal: operation at %d: %w", pos, core.ErrCorrupt)
		}
		if err := s.applyOp(pos, next); err != nil {
			return err
		}
		pos = next
	}
	return nil
}

// parseOp returns the end of the operation at pos if it fits before limit.
func (s *walStore) parseOp(pos, limit int) (int, bool) {
	if limit-pos < walOpHeader {
		return 0, false
	}
	n := int(binary.LittleEndian.Uint32(s.log[pos+walLenOff:]))
	end := pos + walOpHeader + n
	if n > limit-pos-walOpHeader {
		return 0, false
	}
	return end, true
}

// applyOp applies the operation in log[pos:end].
func (s *walStore) applyOp(pos, end int) error {
	kind := core.OpKind(s.log[pos])
	key := core.Key{
		Space: core.Space(s.log[pos+walSpaceOff]),
		ID:    binary.LittleEndian.Uint64(s.log[pos+walIDOff:]),
	}
	val := pos + walOpHeader
	switch kind {
	case core.OpPut:
		s.put(key, val, end-val)
	case core.OpDelete:
		s.del(key)
	case core.OpAppend:
		s.journal = append(s.journal, span{off: val, n: end - val})
	default:
		return fmt.Errorf("wal: operation kind %d: %w", kind, core.ErrCorrupt)
	}
	return nil
}

// compareKey orders keys by (Space, ID).
func compareKey(a, b core.Key) int {
	switch {
	case a.Less(b):
		return -1
	case b.Less(a):
		return 1
	}
	return 0
}

func (s *walStore) put(k core.Key, off, n int) {
	if s.index == nil {
		s.index = make(map[core.Key]span)
	}
	if _, found := s.index[k]; !found {
		s.keys = append(s.keys, k)
		s.sorted = false
	}
	s.index[k] = span{off: off, n: n}
}

func (s *walStore) del(k core.Key) {
	if _, found := s.index[k]; found {
		delete(s.index, k)
		s.sorted = false
	}
}

// compact sorts keys and drops deleted and repeated entries, so that it
// lists exactly the live keys in order.
func (s *walStore) compact() {
	if s.sorted {
		return
	}
	slices.SortFunc(s.keys, compareKey)
	out := s.keys[:0]
	for i, k := range s.keys {
		if _, live := s.index[k]; live && (i == 0 || k != s.keys[i-1]) {
			out = append(out, k)
		}
	}
	s.keys = out
	s.sorted = true
}

// Load implements core.Storage. Values alias the log and are capped, so a
// caller's append cannot overwrite the log.
func (s *walStore) Load(visit func(k core.Key, v []byte) error) error {
	s.compact()
	for _, k := range s.keys {
		e := s.index[k]
		if err := visit(k, s.log[e.off:e.off+e.n:e.off+e.n]); err != nil {
			return err
		}
	}
	return nil
}

// Journal implements core.Storage.
func (s *walStore) Journal(visit func(seq uint64, rec []byte) error) error {
	for i, j := range s.journal {
		if err := visit(uint64(i)+1, s.log[j.off:j.off+j.n:j.off+j.n]); err != nil {
			return err
		}
	}
	return nil
}

// takeCrash returns and clears the mode of the last storage crash.
func (s *walStore) takeCrash() crashMode {
	m := s.crash
	s.crash = crashNone
	return m
}

// recover rebuilds the view from the log, as a restarted process would. A
// torn or corrupt final record is discarded and the log truncated before it.
// Under mutation M09 a torn final record is instead accepted: every whole
// operation in its surviving prefix is kept and applied.
func (s *walStore) recover() error {
	clear(s.index)
	s.keys = s.keys[:0]
	s.sorted = true
	s.journal = s.journal[:0]
	s.dead = false
	s.crash = crashNone
	s.gen++
	pos := 0
	for pos < len(s.log) {
		n, ok := s.verified(pos)
		if !ok {
			return s.recoverTail(pos)
		}
		if err := s.apply(pos); err != nil {
			return err
		}
		pos += walHeaderSize + n
	}
	return nil
}

// verified returns the payload length of the record at pos if the record
// is complete and its checksum matches.
func (s *walStore) verified(pos int) (int, bool) {
	rest := len(s.log) - pos
	if rest < walHeaderSize {
		return 0, false
	}
	n := int(binary.LittleEndian.Uint32(s.log[pos:]))
	if n > rest-walHeaderSize {
		return 0, false
	}
	payload := s.log[pos+walHeaderSize : pos+walHeaderSize+n]
	if crc32.Checksum(payload, walTable) != binary.LittleEndian.Uint32(s.log[pos+walCRCOffset:]) {
		return 0, false
	}
	return n, true
}

// recoverTail handles an unverifiable record at pos, which recovery treats
// as the end of the log.
func (s *walStore) recoverTail(pos int) error {
	if s.mut.Has(mutation.M09) {
		if kept := s.wholeOps(pos); kept > 0 {
			s.log = s.log[:pos+walHeaderSize+kept]
			s.seal(pos, kept)
			return s.apply(pos)
		}
	}
	s.log = s.log[:pos]
	return nil
}

// wholeOps returns the length of the longest run of whole operations in the
// payload of the record at pos, as far as the log holds it.
func (s *walStore) wholeOps(pos int) int {
	from := pos + walHeaderSize
	if from > len(s.log) {
		return 0
	}
	end := from
	for {
		next, ok := s.parseOp(end, len(s.log))
		if !ok {
			return end - from
		}
		end = next
	}
}
