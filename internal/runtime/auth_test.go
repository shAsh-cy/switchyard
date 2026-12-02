package runtime_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

func sealed(t *testing.T, a *runtime.LinkAuth) core.Message {
	t.Helper()
	m := core.Message{ID: 42, Txn: 7, Kind: core.MsgCredit, From: core.NodeSwitch, To: core.BankNode(1),
		Amount: 500, Payer: core.NewAccountID(3, 16), Payee: core.NewAccountID(4, 16), Tenant: 9}
	a.Seal(&m)
	return m
}

func TestLinkAuthAcceptsSealedMessage(t *testing.T) {
	a, err := runtime.NewLinkAuth(testRoot)
	if err != nil {
		t.Fatal(err)
	}
	m := sealed(t, a)
	if err := a.Verify(&m); err != nil {
		t.Fatalf("Verify: %v", err)
	}
}

func TestLinkAuthRejects(t *testing.T) {
	a, _ := runtime.NewLinkAuth(testRoot)
	other, _ := runtime.NewLinkAuth([]byte("ffffffffffffffffffffffffffffffff"))
	cases := map[string]func(m *core.Message){
		"forged tag": func(m *core.Message) { m.Tag = [core.TagSize]byte{1, 2, 3} },
		"zero tag":   func(m *core.Message) { m.Tag = [core.TagSize]byte{} },
		"tampered amount": func(m *core.Message) {
			m.Amount++
		},
		"tampered payee": func(m *core.Message) { m.Payee = core.NewAccountID(4, 99) },
		"wrong link receiver": func(m *core.Message) {
			m.To = core.BankNode(2)
		},
		"wrong link sender": func(m *core.Message) { m.From = core.NodePSP },
		"reversed link":     func(m *core.Message) { m.From, m.To = m.To, m.From },
		"other root key":    func(m *core.Message) { other.Seal(m) },
		"out of range node": func(m *core.Message) { m.To = core.MaxNodes },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			m := sealed(t, a)
			mutate(&m)
			if err := a.Verify(&m); !errors.Is(err, core.ErrAuth) {
				t.Fatalf("Verify = %v, want ErrAuth", err)
			}
		})
	}
}

func TestLinkAuthSealedForAnotherLinkFails(t *testing.T) {
	a, _ := runtime.NewLinkAuth(testRoot)
	m := core.Message{ID: 1, Kind: core.MsgDebitReserve, From: core.NodeSwitch, To: core.BankNode(0)}
	a.Seal(&m)
	tag := m.Tag
	m.To = core.BankNode(1)
	a.Seal(&m)
	if m.Tag == tag {
		t.Fatal("two links share a key")
	}
}

func TestLinkAuthRejectsShortKey(t *testing.T) {
	if _, err := runtime.NewLinkAuth(make([]byte, runtime.MinRootKeySize-1)); !errors.Is(err, runtime.ErrShortKey) {
		t.Fatalf("err = %v", err)
	}
}

func TestUnauthenticatedMessageNeverReachesActor(t *testing.T) {
	rec := newRecorder()
	a, _ := runtime.NewLinkAuth(testRoot)
	wrong, _ := runtime.NewLinkAuth([]byte("ffffffffffffffffffffffffffffffff"))
	handled := make(chan core.Message, 4)
	f := func(core.Env) (core.Actor, error) { return &spy{handled: handled}, nil }
	// Message 1 is sealed with an impostor's key; message 2 is genuine. The
	// mailbox is FIFO, so once the actor sees message 2, message 1 has been
	// verified and dropped.
	rt, err := runtime.New(runtime.Config{}, runtime.Deps{Time: runtime.SystemTime{}, Rand: runtime.CryptoRand{},
		Auth: splitAuth{good: a, bad: wrong, badID: 1}, Sink: rec, Client: rec},
		[]runtime.NodeSpec{{ID: core.NodePSP, Factory: f, Store: memstore.New()}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rt.Start(ctx)
	defer func() { cancel(); rt.Wait() }()
	for id := core.MsgID(1); id <= 2; id++ {
		if err := rt.Admit(&core.Message{ID: id, Kind: core.MsgClientPay, To: core.NodePSP}); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case m := <-handled:
		if m.ID != 2 {
			t.Fatalf("actor received unauthenticated message %d", m.ID)
		}
	case <-time.After(testTimeout):
		t.Fatal("genuine message not delivered")
	}
	if rt.Dropped() != 1 {
		t.Fatalf("dropped = %d, want 1", rt.Dropped())
	}
}

// splitAuth seals message badID with the bad authenticator and everything
// else with the good one, and always verifies with the good one.
type splitAuth struct {
	good, bad core.Authenticator
	badID     core.MsgID
}

func (s splitAuth) Seal(m *core.Message) {
	if m.ID == s.badID {
		s.bad.Seal(m)
		return
	}
	s.good.Seal(m)
}

func (s splitAuth) Verify(m *core.Message) error { return s.good.Verify(m) }

type spy struct{ handled chan core.Message }

func (s *spy) Recover() error               { return nil }
func (s *spy) Handle(m *core.Message) error { s.handled <- *m; return nil }
func (s *spy) Fire(core.Timer) error        { return nil }
