package pgstore

import (
	"fmt"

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

// encodeCheck returns checkGenerationSQL's parameters: the namespace and
// node already encoded as updateSQL's first two parameters, and gen.
func encodeCheck(m *pgtype.Map, params [][]byte, gen int64) ([][]byte, error) {
	buf, err := m.Encode(pgtype.Int8OID, pgtype.BinaryFormatCode, gen, nil)
	if err != nil {
		return nil, fmt.Errorf("generation: %w", err)
	}
	return [][]byte{params[0], params[1], buf}, nil
}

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

// collapse keeps the last Put or Delete of each key, which is the batch's
// effect on that key, and every Append in order. Values alias b and must
// be encoded before b changes.
func collapse(b *core.Batch) updateArgs {
	last := make(map[core.Key]int, b.Len())
	for i := range b.Len() {
		if op := b.Op(i); op.Kind != core.OpAppend {
			last[op.Key] = i
		}
	}
	var a updateArgs
	for i := range b.Len() {
		op := b.Op(i)
		switch op.Kind {
		case core.OpAppend:
			a.records = append(a.records, nonNil(op.Value))
		case core.OpPut:
			if last[op.Key] == i {
				a.putSpaces = append(a.putSpaces, int16(op.Key.Space))
				a.putIDs = append(a.putIDs, encodeID(op.Key.ID))
				a.putValues = append(a.putValues, nonNil(op.Value))
			}
		case core.OpDelete:
			if last[op.Key] == i {
				a.delSpaces = append(a.delSpaces, int16(op.Key.Space))
				a.delIDs = append(a.delIDs, encodeID(op.Key.ID))
			}
		}
	}
	return a
}

// nonNil turns an empty value into a zero-length one: pgx encodes a nil
// slice as SQL NULL, but the stored value is an empty byte string.
func nonNil(v []byte) []byte {
	if v == nil {
		return []byte{}
	}
	return v
}

// encode returns updateSQL's parameters in binary format. The encoded
// buffers are copies, so b may change afterwards.
func (a *updateArgs) encode(m *pgtype.Map, namespace int64, node int16) ([][]byte, error) {
	args := []any{namespace, node, a.delSpaces, a.delIDs, a.putSpaces, a.putIDs, a.putValues, a.records}
	out := make([][]byte, len(args))
	for i, arg := range args {
		buf, err := m.Encode(updateParamOIDs[i], pgtype.BinaryFormatCode, arg, nil)
		if err != nil {
			return nil, fmt.Errorf("parameter %d: %w", i+1, err)
		}
		out[i] = buf
	}
	return out, nil
}
