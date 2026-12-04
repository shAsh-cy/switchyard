package runtime_test

import (
	"context"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// echoRuntime runs one echo actor as the PSP on memstore.
func echoRuntime(b *testing.B) (*runtime.Runtime, *recorder) {
	b.Helper()
	auth, err := runtime.NewLinkAuth(testRoot)
	if err != nil {
		b.Fatal(err)
	}
	rec := newRecorder()
	rec.discard = true
	factory := func(env core.Env) (core.Actor, error) { return &echo{env: env}, nil }
	deps := runtime.Deps{Time: runtimetest.NewManualTime(time.Unix(1_700_000_000, 0)), Rand: runtime.CryptoRand{},
		Auth: auth, Sink: rec, Client: rec}
	rt, err := runtime.New(runtime.Config{MailboxSize: 1024, AdmitLimit: 1024}, deps,
		[]runtime.NodeSpec{{ID: core.NodePSP, Factory: factory, Store: memstore.New()}})
	if err != nil {
		b.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rt.Start(ctx)
	b.Cleanup(func() { cancel(); rt.Wait() })
	return rt, rec
}

// BenchmarkStepOneAtATime measures one message through the runtime with
// nothing else queued: admission, authentication, a drain of one step,
// its commit to memstore, and the reply to the client.
func BenchmarkStepOneAtATime(b *testing.B) {
	rt, rec := echoRuntime(b)
	b.ReportAllocs()
	var id core.MsgID
	for b.Loop() {
		id++
		m := core.Message{ID: id, Txn: core.TxnID(id), Kind: core.MsgClientPay, To: core.NodePSP}
		if err := rt.Admit(&m); err != nil {
			b.Fatal(err)
		}
		<-rec.replies
	}
}

// BenchmarkStepGroupCommit measures the same work per message when a full
// drain of DefaultMaxDrain messages is queued at once and committed with
// one Update.
func BenchmarkStepGroupCommit(b *testing.B) {
	rt, rec := echoRuntime(b)
	b.ReportAllocs()
	var id core.MsgID
	for b.Loop() {
		for range runtime.DefaultMaxDrain {
			id++
			m := core.Message{ID: id, Txn: core.TxnID(id), Kind: core.MsgClientPay, To: core.NodePSP}
			if err := rt.Admit(&m); err != nil {
				b.Fatal(err)
			}
		}
		for range runtime.DefaultMaxDrain {
			<-rec.replies
		}
	}
	b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N*runtime.DefaultMaxDrain), "ns/msg")
}
