// Package trace encodes and decodes the binary trace format specified in
// docs/TRACE_FORMAT.md, and computes the final state hash of a run.
//
// A trace is a 64-byte header followed by one 64-byte record per event. The
// record at index i (from 0) has sequence number i+1, so any event can be
// read in O(1). The Recorder appends records to a reusable buffer without
// allocating per event; the Decoder gives random access to records and walks
// causal chains.
package trace

import (
	"encoding/binary"
	"errors"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Format constants from docs/TRACE_FORMAT.md.
const (
	// Version is the trace format version written and accepted.
	Version = 1
	// HeaderSize is the size of the file header in bytes.
	HeaderSize = 64
	// RecordSize is the size of one event record in bytes.
	RecordSize = 64
)

// Magic is the ASCII file signature at offset 0.
const Magic = "SWTR"

// Header field offsets.
const (
	hdrMagic         = 0
	hdrVersion       = 4
	hdrRecordSize    = 6
	hdrSeed          = 8
	hdrMutations     = 16
	hdrProfileDigest = 24
	hdrNodes         = 32
	hdrBanks         = 33
	hdrReserved      = 34
)

// Record field offsets.
const (
	recTime      = 0
	recCause     = 8
	recTxn       = 16
	recMsgID     = 24
	recAmount    = 32
	recAccount   = 40
	recAccount2  = 48
	recKind      = 56
	recNode      = 57
	recPeer      = 58
	recMsg       = 59
	recStateFrom = 60
	recStateTo   = 61
	recResult    = 62
	recFlags     = 63
)

// ErrFormat reports bytes that are not a valid version 1 trace.
var ErrFormat = errors.New("trace: invalid format")

// ErrRange reports a record index or sequence number outside the trace.
var ErrRange = errors.New("trace: record out of range")

// Header is the decoded file header.
type Header struct {
	// Seed is the simulator seed of the run.
	Seed uint64
	// Mutations is mutation.Set.Bits(): bit n set means Mnn was enabled.
	Mutations uint64
	// ProfileDigest is the FNV-1a 64 digest of the encoded fault profile.
	ProfileDigest uint64
	// Nodes counts every node: client, PSP, switch, and banks.
	Nodes uint8
	// Banks counts the banks.
	Banks uint8
}

// AppendBinary appends the HeaderSize-byte encoding of h to dst.
func (h *Header) AppendBinary(dst []byte) []byte {
	le := binary.LittleEndian
	dst = append(dst, Magic...)
	dst = le.AppendUint16(dst, Version)
	dst = le.AppendUint16(dst, RecordSize)
	dst = le.AppendUint64(dst, h.Seed)
	dst = le.AppendUint64(dst, h.Mutations)
	dst = le.AppendUint64(dst, h.ProfileDigest)
	dst = append(dst, h.Nodes, h.Banks)
	var reserved [HeaderSize - hdrReserved]byte
	return append(dst, reserved[:]...)
}

// DecodeHeader decodes and validates the header at the start of b.
func DecodeHeader(b []byte) (Header, error) {
	if len(b) < HeaderSize || string(b[hdrMagic:hdrVersion]) != Magic {
		return Header{}, ErrFormat
	}
	le := binary.LittleEndian
	if le.Uint16(b[hdrVersion:]) != Version || le.Uint16(b[hdrRecordSize:]) != RecordSize {
		return Header{}, ErrFormat
	}
	for _, c := range b[hdrReserved:HeaderSize] {
		if c != 0 {
			return Header{}, ErrFormat
		}
	}
	return Header{
		Seed:          le.Uint64(b[hdrSeed:]),
		Mutations:     le.Uint64(b[hdrMutations:]),
		ProfileDigest: le.Uint64(b[hdrProfileDigest:]),
		Nodes:         b[hdrNodes],
		Banks:         b[hdrBanks],
	}, nil
}

// AppendRecord appends the RecordSize-byte encoding of e to dst. Seq is not
// encoded: it is implied by the record's position.
func AppendRecord(dst []byte, e *core.Event) []byte {
	le := binary.LittleEndian
	dst = le.AppendUint64(dst, uint64(e.Time))
	dst = le.AppendUint64(dst, e.Cause)
	dst = le.AppendUint64(dst, uint64(e.Txn))
	dst = le.AppendUint64(dst, uint64(e.MsgID))
	dst = le.AppendUint64(dst, uint64(e.Amount))
	dst = le.AppendUint64(dst, uint64(e.Account))
	dst = le.AppendUint64(dst, uint64(e.Account2))
	return append(dst, byte(e.Kind), byte(e.Node), byte(e.Peer), byte(e.Msg),
		byte(e.StateFrom), byte(e.StateTo), byte(e.Result), e.Flags)
}

// DecodeRecord decodes the RecordSize bytes of b into e and sets e.Seq to
// seq. It returns ErrFormat if b is shorter than RecordSize.
func DecodeRecord(b []byte, seq uint64, e *core.Event) error {
	if len(b) < RecordSize {
		return ErrFormat
	}
	le := binary.LittleEndian
	*e = core.Event{
		Seq:       seq,
		Time:      core.Time(le.Uint64(b[recTime:])),
		Cause:     le.Uint64(b[recCause:]),
		Txn:       core.TxnID(le.Uint64(b[recTxn:])),
		MsgID:     core.MsgID(le.Uint64(b[recMsgID:])),
		Amount:    core.Paise(le.Uint64(b[recAmount:])),
		Account:   core.AccountID(le.Uint64(b[recAccount:])),
		Account2:  core.AccountID(le.Uint64(b[recAccount2:])),
		Kind:      core.EventKind(b[recKind]),
		Node:      core.NodeID(b[recNode]),
		Peer:      core.NodeID(b[recPeer]),
		Msg:       core.MsgKind(b[recMsg]),
		StateFrom: core.StateCode(b[recStateFrom]),
		StateTo:   core.StateCode(b[recStateTo]),
		Result:    core.Result(b[recResult]),
		Flags:     b[recFlags],
	}
	return nil
}
