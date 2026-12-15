package runtime

import (
	"bytes"
	"log/slog"
	"sync/atomic"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// benchMessage is a Credit from the switch to a bank, sealed and verified
// by the benchmarks below.
func benchMessage() core.Message {
	return core.Message{ID: 42, Txn: 7, Kind: core.MsgCredit, From: core.NodeSwitch, To: core.BankNode(1),
		Amount: 500, Payer: core.NewAccountID(3, 16), Payee: core.NewAccountID(4, 16), Tenant: 9}
}

func benchAuth(b *testing.B) *LinkAuth {
	a, err := NewLinkAuth(bytes.Repeat([]byte{3}, MinRootKeySize))
	if err != nil {
		b.Fatal(err)
	}
	return a
}

// BenchmarkLinkAuth seals and verifies one message.
func BenchmarkLinkAuth(b *testing.B) {
	a := benchAuth(b)
	m := benchMessage()
	b.ReportAllocs()
	for b.Loop() {
		a.Seal(&m)
		if err := a.Verify(&m); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkTransportSend sends one message through the scenario
// interceptor, with no scenario pending, into a mailbox, and takes it out.
func BenchmarkTransportSend(b *testing.B) {
	t := &Transport{auth: benchAuth(b), chain: []Interceptor{NewScenarios(1)}, admitLimit: 1,
		log: slog.New(slog.DiscardHandler), queued: &atomic.Int64{}}
	m := benchMessage()
	box := newMailbox(1)
	t.boxes[m.To] = box
	b.ReportAllocs()
	for b.Loop() {
		t.send(&m)
		<-box.msgs
	}
}

// BenchmarkScenariosIntercept passes one message through the scenario
// interceptor with no scenario pending.
func BenchmarkScenariosIntercept(b *testing.B) {
	s := NewScenarios(1)
	m := benchMessage()
	out := make([]core.Message, 0, 1)
	b.ReportAllocs()
	for b.Loop() {
		out = s.Intercept(m, out[:0])
	}
}
