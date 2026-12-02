package core

import "encoding/binary"

// MsgKind is the type of a message. Values are part of the wire and trace
// formats; do not renumber.
type MsgKind uint8

// Message kinds. Requests and their replies share a MsgID.
const (
	MsgNone MsgKind = 0

	// Client to PSP.
	MsgClientPay    MsgKind = 1 // new payment request with an idempotency key
	MsgClientStatus MsgKind = 2 // status query by idempotency key
	MsgClientReply  MsgKind = 3 // PSP to client: Txn and Status

	// PSP to switch.
	MsgPay         MsgKind = 10
	MsgStatus      MsgKind = 11
	MsgStatusReply MsgKind = 12 // answers both Pay and Status with the current PaymentStatus

	// Switch to remitter bank.
	MsgDebitReserve MsgKind = 20
	MsgReserveReply MsgKind = 21 // RESERVED or DECLINED
	MsgDebitCommit  MsgKind = 22
	MsgCommitReply  MsgKind = 23 // COMMITTED
	MsgDebitVoid    MsgKind = 24
	MsgVoidReply    MsgKind = 25 // VOIDED

	// Switch to beneficiary bank.
	MsgCredit       MsgKind = 30
	MsgCreditReply  MsgKind = 31 // CREDITED or DECLINED
	MsgCreditCancel MsgKind = 32
	MsgCancelReply  MsgKind = 33 // CANCELLED or ALREADY_CREDITED

	// Client to bank: open a customer account with an opening balance posted
	// from the funding account. Used by the sandbox; the simulator uses
	// Genesis instead.
	MsgOpenAccount MsgKind = 40
	MsgOpenReply   MsgKind = 41 // OPENED
)

// IsReply reports whether k is a reply kind.
func (k MsgKind) IsReply() bool { return replyKinds[k] }

var replyKinds = [256]bool{
	MsgClientReply: true, MsgStatusReply: true, MsgReserveReply: true, MsgCommitReply: true,
	MsgVoidReply: true, MsgCreditReply: true, MsgCancelReply: true, MsgOpenReply: true,
}

// Result is the outcome carried by a bank reply.
type Result uint8

// Results. Values are part of the wire and trace formats; do not renumber.
const (
	ResultNone            Result = 0
	ResultReserved        Result = 1
	ResultDeclined        Result = 2
	ResultCommitted       Result = 3
	ResultVoided          Result = 4
	ResultCredited        Result = 5
	ResultCancelled       Result = 6
	ResultAlreadyCredited Result = 7
	ResultOpened          Result = 8
)

// Reason explains a DECLINED result or a rejected request. Informational only:
// protocol decisions depend on Result, never on Reason.
type Reason uint8

// Reasons.
const (
	ReasonNone              Reason = 0
	ReasonInsufficientFunds Reason = 1
	ReasonUnknownAccount    Reason = 2
	ReasonTombstoned        Reason = 3 // refused because a void or cancel arrived first
	ReasonInvalid           Reason = 4 // amount out of range, overflow, or malformed request
	ReasonIdemMismatch      Reason = 5
)

// TagSize is the size of a message authentication tag (HMAC-SHA-256).
const TagSize = 32

// Message is the single message type exchanged between actors. It is a flat
// value type so that the simulator can queue it without allocation. Fields
// that a kind does not use are zero.
type Message struct {
	ID          MsgID
	Txn         TxnID
	Tenant      TenantID
	Amount      Paise
	Payer       AccountID
	Payee       AccountID
	Key         IdemKey
	Fingerprint Fingerprint
	Kind        MsgKind
	From        NodeID
	To          NodeID
	Result      Result
	Reason      Reason
	Status      PaymentStatus
	// Tag authenticates the encoded body on the link From->To. It is zero when
	// the Authenticator is a no-op.
	Tag [TagSize]byte
}

// Wire format constants. See docs/TRACE_FORMAT.md §Message encoding.
const (
	// WireVersion is the first byte of every encoded message body.
	WireVersion = 1
	// BodySize is the size of the authenticated part of an encoded message.
	BodySize = 72
	// EncodedSize is BodySize plus the tag.
	EncodedSize = BodySize + TagSize
)

// AppendBody appends the BodySize-byte little-endian body of m to dst. The
// body is what an Authenticator signs.
func (m *Message) AppendBody(dst []byte) []byte {
	dst = append(dst, WireVersion, byte(m.Kind), byte(m.From), byte(m.To),
		byte(m.Result), byte(m.Reason), byte(m.Status), 0)
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.ID))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Txn))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Amount))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Payer))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Payee))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Key))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Fingerprint))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(m.Tenant))
	return dst
}

// AppendBinary appends the EncodedSize-byte encoding of m (body then tag).
func (m *Message) AppendBinary(dst []byte) []byte {
	dst = m.AppendBody(dst)
	return append(dst, m.Tag[:]...)
}

// DecodeMessage decodes an EncodedSize-byte encoding into m.
func DecodeMessage(b []byte, m *Message) error {
	if len(b) != EncodedSize || b[0] != WireVersion || b[7] != 0 {
		return ErrCodec
	}
	m.Kind = MsgKind(b[1])
	m.From = NodeID(b[2])
	m.To = NodeID(b[3])
	m.Result = Result(b[4])
	m.Reason = Reason(b[5])
	m.Status = PaymentStatus(b[6])
	le := binary.LittleEndian
	m.ID = MsgID(le.Uint64(b[8:]))
	m.Txn = TxnID(le.Uint64(b[16:]))
	m.Amount = Paise(le.Uint64(b[24:]))
	m.Payer = AccountID(le.Uint64(b[32:]))
	m.Payee = AccountID(le.Uint64(b[40:]))
	m.Key = IdemKey(le.Uint64(b[48:]))
	m.Fingerprint = Fingerprint(le.Uint64(b[56:]))
	m.Tenant = TenantID(le.Uint64(b[64:]))
	copy(m.Tag[:], b[BodySize:])
	return nil
}
