package pgstore

import (
	"encoding/binary"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// updateSQL applies one collapsed batch as a single statement, so it runs as
// one implicit transaction in one round trip. Its data-modifying CTEs see
// the same snapshot and must not touch a row twice; collapse guarantees that
// by keeping only the last operation per key. Journal records take the next
// sequence numbers after the node's current maximum, read through the
// primary key.
//
// Parameters: $1 namespace, $2 node, $3 and $4 deleted spaces and IDs, $5 to
// $7 put spaces, IDs, and values, $8 appended records.
const updateSQL = `WITH deleted AS (
    DELETE FROM storage_kv AS kv
    USING unnest($3::smallint[], $4::bigint[]) AS d(space, id)
    WHERE kv.namespace = $1 AND kv.node = $2 AND kv.space = d.space AND kv.id = d.id
), put AS (
    INSERT INTO storage_kv (namespace, node, space, id, value)
    SELECT $1, $2, p.space, p.id, p.value
    FROM unnest($5::smallint[], $6::bigint[], $7::bytea[]) AS p(space, id, value)
    ON CONFLICT (namespace, node, space, id) DO UPDATE SET value = EXCLUDED.value
)
INSERT INTO storage_journal (namespace, node, seq, record)
SELECT $1, $2,
    (SELECT coalesce(max(j.seq), 0) FROM storage_journal AS j
     WHERE j.namespace = $1 AND j.node = $2) + a.ord,
    a.record
FROM unnest($8::bytea[]) WITH ORDINALITY AS a(record, ord)`

// fenceSQL increments the node's generation, creating it at 1, and returns
// the new value. Its row lock waits for every transaction that holds the
// share lock taken by checkGenerationSQL.
const fenceSQL = `INSERT INTO storage_node (namespace, node, generation) VALUES ($1, $2, 1)
ON CONFLICT (namespace, node) DO UPDATE SET generation = storage_node.generation + 1
RETURNING generation`

// checkGenerationSQL runs before updateSQL in the same transaction. It
// share-locks the node's row if the row still holds generation $3 and
// fails with SQLSTATE SYF01 otherwise (migration 0002).
const checkGenerationSQL = `SELECT storage_check_generation($1, $2, $3)`

// checkParamOIDs are the types of checkGenerationSQL's parameters.
var checkParamOIDs = []uint32{pgtype.Int8OID, pgtype.Int2OID, pgtype.Int8OID}

// updateParamOIDs are the types of updateSQL's parameters. Sending them
// explicitly lets the statement run without a describe round trip.
var updateParamOIDs = []uint32{
	pgtype.Int8OID, pgtype.Int2OID,
	pgtype.Int2ArrayOID, pgtype.Int8ArrayOID,
	pgtype.Int2ArrayOID, pgtype.Int8ArrayOID, pgtype.ByteaArrayOID,
	pgtype.ByteaArrayOID,
}

// binaryFormat sends every parameter in binary, so bytea values are not
// doubled by hex text encoding.
var binaryFormat = []int16{pgtype.BinaryFormatCode}

// signBit maps uint64 key IDs onto bigint so that signed order equals
// unsigned order: flipping the top bit moves 0 to MinInt64 and MaxUint64
// to MaxInt64.
const signBit uint64 = 1 << 63

func encodeID(id uint64) int64 { return int64(id ^ signBit) }

func decodeID(id int64) uint64 { return uint64(id) ^ signBit }

// updateArgs is a batch reduced to the final effect on each key, as the
// column arrays updateSQL takes.
type updateArgs struct {
	delSpaces []int16
	delIDs    []int64
	putSpaces []int16
	putIDs    []int64
	putValues [][]byte
	records   [][]byte
}

// updateScratch is the space one Store reuses for every Update: the
// collapsed batch and the encoded parameters. A Store has one writer, its
// actor, so one scratch serves every Update.
type updateScratch struct {
	// last maps each key to the index of its last Put or Delete.
	last      map[core.Key]int
	args      updateArgs
	namespace int64
	node      int16
	// params holds updateSQL's encoded parameters and check
	// checkGenerationSQL's.
	params [][]byte
	check  [][]byte
}

func newUpdateScratch(namespace int64, node int16) *updateScratch {
	return &updateScratch{last: map[core.Key]int{}, namespace: namespace, node: node,
		params: make([][]byte, len(updateParamOIDs)), check: make([][]byte, len(checkParamOIDs))}
}

// collapse keeps the last Put or Delete of each key, which is the batch's
// effect on that key, and every Append in order. Values alias b and must
// be encoded before b changes.
func (sc *updateScratch) collapse(b *core.Batch) {
	clear(sc.last)
	for i := range b.Len() {
		if op := b.Op(i); op.Kind != core.OpAppend {
			sc.last[op.Key] = i
		}
	}
	a := &sc.args
	clear(a.putValues)
	clear(a.records)
	a.delSpaces, a.delIDs, a.putSpaces, a.putIDs = a.delSpaces[:0], a.delIDs[:0], a.putSpaces[:0], a.putIDs[:0]
	a.putValues, a.records = a.putValues[:0], a.records[:0]
	for i := range b.Len() {
		op := b.Op(i)
		switch op.Kind {
		case core.OpAppend:
			a.records = append(a.records, nonNil(op.Value))
		case core.OpPut:
			if sc.last[op.Key] == i {
				a.putSpaces = append(a.putSpaces, int16(op.Key.Space))
				a.putIDs = append(a.putIDs, encodeID(op.Key.ID))
				a.putValues = append(a.putValues, nonNil(op.Value))
			}
		case core.OpDelete:
			if sc.last[op.Key] == i {
				a.delSpaces = append(a.delSpaces, int16(op.Key.Space))
				a.delIDs = append(a.delIDs, encodeID(op.Key.ID))
			}
		}
	}
}

// nonNil turns an empty value into a zero-length one: pgx encodes a nil
// slice as SQL NULL, but the stored value is an empty byte string.
func nonNil(v []byte) []byte {
	if v == nil {
		return []byte{}
	}
	return v
}

// encode encodes the collapsed batch as updateSQL's parameters, and the
// generation check's, in PostgreSQL's binary format, into buffers reused
// from the last Update. The encoded buffers are copies, so the batch may
// change afterwards; they stay valid until the next encode. The encoding
// is written here rather than through pgtype, whose generic array plans
// allocate for every element.
func (sc *updateScratch) encode(gen int64) (params, check [][]byte) {
	a, p := &sc.args, sc.params
	p[0] = binary.BigEndian.AppendUint64(p[0][:0], uint64(sc.namespace))
	p[1] = binary.BigEndian.AppendUint16(p[1][:0], uint16(sc.node))
	p[2] = appendInt2Array(p[2][:0], a.delSpaces)
	p[3] = appendInt8Array(p[3][:0], a.delIDs)
	p[4] = appendInt2Array(p[4][:0], a.putSpaces)
	p[5] = appendInt8Array(p[5][:0], a.putIDs)
	p[6] = appendByteaArray(p[6][:0], a.putValues)
	p[7] = appendByteaArray(p[7][:0], a.records)
	sc.check[0], sc.check[1] = p[0], p[1]
	sc.check[2] = binary.BigEndian.AppendUint64(sc.check[2][:0], uint64(gen))
	return p, sc.check
}

// Sizes in PostgreSQL's binary encoding.
const (
	int2Size = 2
	int8Size = 8
)

// appendArrayHeader appends the binary header of a one-dimensional array
// of n elements of type oid, without NULLs, indexed from 1, as pgtype
// writes it, an empty array included.
func appendArrayHeader(buf []byte, oid uint32, n int) []byte {
	buf = binary.BigEndian.AppendUint32(buf, 1)
	buf = binary.BigEndian.AppendUint32(buf, 0)
	buf = binary.BigEndian.AppendUint32(buf, oid)
	buf = binary.BigEndian.AppendUint32(buf, uint32(n))
	return binary.BigEndian.AppendUint32(buf, 1)
}

func appendInt2Array(buf []byte, vs []int16) []byte {
	buf = appendArrayHeader(buf, pgtype.Int2OID, len(vs))
	for _, v := range vs {
		buf = binary.BigEndian.AppendUint32(buf, int2Size)
		buf = binary.BigEndian.AppendUint16(buf, uint16(v))
	}
	return buf
}

func appendInt8Array(buf []byte, vs []int64) []byte {
	buf = appendArrayHeader(buf, pgtype.Int8OID, len(vs))
	for _, v := range vs {
		buf = binary.BigEndian.AppendUint32(buf, int8Size)
		buf = binary.BigEndian.AppendUint64(buf, uint64(v))
	}
	return buf
}

func appendByteaArray(buf []byte, vs [][]byte) []byte {
	buf = appendArrayHeader(buf, pgtype.ByteaOID, len(vs))
	for _, v := range vs {
		buf = binary.BigEndian.AppendUint32(buf, uint32(len(v)))
		buf = append(buf, v...)
	}
	return buf
}
