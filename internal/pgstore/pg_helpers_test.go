//go:build pg

package pgstore

import (
	"context"
	"fmt"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// databaseURLEnv names the variable scripts/with-postgres.sh sets.
const databaseURLEnv = "SWITCHYARD_TEST_DATABASE_URL"

// namespaceBase makes namespaces unique across runs against a database that
// outlives the test process; nextNamespace makes them unique within a run.
var (
	namespaceBase = time.Now().UnixNano()
	namespaceSeq  atomic.Int64
)

func nextNamespace() int64 { return namespaceBase + namespaceSeq.Add(1) }

func TestMain(m *testing.M) {
	url := os.Getenv(databaseURLEnv)
	if url == "" {
		fmt.Fprintf(os.Stderr, "pgstore: %s is not set; run through scripts/with-postgres.sh\n", databaseURLEnv)
		os.Exit(1)
	}
	if err := migrateOnce(url); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func migrateOnce(url string) error {
	cfg, err := ParsePoolConfig(url)
	if err != nil {
		return err
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	return Migrate(context.Background(), pool, StorageMigrations())
}

// newPool returns a pool on the test database, closed when t ends. Each
// configure function may adjust the configuration first.
func newPool(t testing.TB, configure ...func(*pgxpool.Config)) *pgxpool.Pool {
	t.Helper()
	cfg, err := ParsePoolConfig(os.Getenv(databaseURLEnv))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range configure {
		c(cfg)
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// backend runs the conformance suite. Fresh uses a new namespace; Reopen
// builds a new Store on a new pool, so nothing but the database carries
// over.
type backend struct {
	pool *pgxpool.Pool
	node core.NodeID
}

func (b backend) Fresh(*testing.T) core.Storage {
	return New(b.pool, nextNamespace(), b.node)
}

func (b backend) Reopen(t *testing.T, s core.Storage) core.Storage {
	st, ok := s.(*Store)
	if !ok {
		t.Fatalf("Reopen got %T", s)
	}
	return New(newPool(t), st.namespace, core.NodeID(st.node))
}

// fault is a failure the meteredConn injects into its next write.
type fault int

const (
	faultNone fault = iota
	// faultCloseAfterWrite sends the whole write, then closes the socket
	// before the reply can be read: the server may commit.
	faultCloseAfterWrite
	// faultCloseMidWrite sends half of the write, then closes the socket:
	// the server sees an incomplete message.
	faultCloseMidWrite
)

// meter counts round trips on every connection of a pool: a write that
// follows a read (or is the first write) starts a new flight.
type meter struct {
	mu       sync.Mutex
	flights  int
	lastRead bool
	armed    fault
}

func (m *meter) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.flights
}

func (m *meter) arm(f fault) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.armed = f
}

// meteredPool returns a single-connection pool whose socket is metered by
// m. Pinging is off so that every round trip on the socket is the store's.
func meteredPool(t testing.TB, m *meter) *pgxpool.Pool {
	m.lastRead = true
	return newPool(t, func(cfg *pgxpool.Config) {
		cfg.MaxConns = 1
		cfg.ShouldPing = func(context.Context, pgxpool.ShouldPingParams) bool { return false }
		cfg.ConnConfig.DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
			c, err := (&net.Dialer{}).DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			return &meteredConn{Conn: c, m: m}, nil
		}
	})
}

type meteredConn struct {
	net.Conn
	m *meter
}

func (c *meteredConn) Write(p []byte) (int, error) {
	c.m.mu.Lock()
	if c.m.lastRead {
		c.m.flights++
		c.m.lastRead = false
	}
	f := c.m.armed
	c.m.armed = faultNone
	c.m.mu.Unlock()
	switch f {
	case faultCloseAfterWrite:
		n, err := c.Conn.Write(p)
		_ = c.Close()
		return n, err
	case faultCloseMidWrite:
		n, _ := c.Conn.Write(p[:len(p)/2])
		_ = c.Close()
		return n, net.ErrClosed
	case faultNone:
	}
	return c.Conn.Write(p)
}

func (c *meteredConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.m.mu.Lock()
	c.m.lastRead = true
	c.m.mu.Unlock()
	return n, err
}

// snapshot is a store's full observable contents.
type snapshot struct {
	keys    map[core.Key]string
	journal []string
}

func readAll(t testing.TB, s core.Storage) snapshot {
	t.Helper()
	snap := snapshot{keys: map[core.Key]string{}}
	if err := s.Load(func(k core.Key, v []byte) error {
		snap.keys[k] = string(v)
		return nil
	}); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := s.Journal(func(_ uint64, rec []byte) error {
		snap.journal = append(snap.journal, string(rec))
		return nil
	}); err != nil {
		t.Fatalf("Journal: %v", err)
	}
	return snap
}

func mustUpdate(t testing.TB, s core.Storage, b *core.Batch) {
	t.Helper()
	if err := s.Update(b); err != nil {
		t.Fatalf("Update: %v", err)
	}
}
