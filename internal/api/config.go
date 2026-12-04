package api

import (
	"fmt"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// SeedAccount is one account opened in every new sandbox.
type SeedAccount struct {
	// Bank counts from 0: bank1 is 0.
	Bank    int
	Label   string
	Opening core.Paise
}

// Config holds the API's limits. Zero values select the defaults below.
type Config struct {
	// WebOrigin is the only origin allowed by CORS. Empty disables CORS.
	WebOrigin string
	// SandboxTTL is the lifetime of a sandbox.
	SandboxTTL time.Duration
	// TrustedProxyHops is the number of reverse proxies in front of the
	// server that append to X-Forwarded-For. 0, the default, ignores the
	// header and keys clients by the connection's address. See clientAddr.
	TrustedProxyHops int
	// SandboxesPerOrigin caps the live sandboxes created from one client
	// address (one IPv4 address or IPv6 /64).
	SandboxesPerOrigin int
	// AccountsPerSandbox caps the accounts of a sandbox.
	AccountsPerSandbox int
	// PaymentsPerSandbox caps the payments of a sandbox.
	PaymentsPerSandbox int
	// Seed lists the accounts opened in every new sandbox.
	Seed []SeedAccount
	// MaxBodyBytes caps request bodies.
	MaxBodyBytes int64
	// DefaultWait is the payment creation wait when the client gives none.
	DefaultWait time.Duration
	// MaxWait caps every wait parameter. The spec allows up to 10 s.
	MaxWait time.Duration
	// SubmitTimeout bounds the wait for the protocol to accept a request:
	// the PSP's Pay for a payment, the bank's reply for an account.
	SubmitTimeout time.Duration
	// StoreTimeout bounds each repository call.
	StoreTimeout time.Duration
	// CreateRate limits sandbox creation per client address.
	CreateRate Rate
	// IPRate limits all requests per client address.
	IPRate Rate
	// KeyRate limits authenticated requests per API key.
	KeyRate Rate
	// AuthFailRate limits failed authentications per client address; an
	// address that exhausts it is refused before its key is checked.
	AuthFailRate Rate
	// LimiterKeys caps the buckets of each rate limiter.
	LimiterKeys int
	// CachedKeys caps the API keys held in memory; up to
	// CachedKeys * AccountsPerSandbox accounts are held as well.
	CachedKeys int
	// CleanupInterval is the period of the expiry cleanup task.
	CleanupInterval time.Duration
}

// Defaults.
const (
	DefaultSandboxTTL         = 24 * time.Hour
	DefaultSandboxesPerOrigin = 5
	DefaultAccountsPerSandbox = 6
	DefaultPaymentsPerSandbox = 1000
	DefaultMaxBodyBytes       = 4 << 10
	DefaultWait               = 5 * time.Second
	DefaultMaxWait            = 10 * time.Second
	DefaultSubmitTimeout      = 5 * time.Second
	DefaultStoreTimeout       = 3 * time.Second
	DefaultLimiterKeys        = 100_000
	DefaultCachedKeys         = 10_000
	DefaultCleanupInterval    = time.Minute
	// DefaultOpening is the opening balance of each seeded account,
	// 10,000.00 INR.
	DefaultOpening core.Paise = 10_000_00
	// sandboxBanks is the number of banks in the sandbox.
	sandboxBanks = 3
)

// Default rate parameters: sandbox creation 10 per hour with a burst of 5,
// any request 20 per second per IP with a burst of 40, authenticated
// requests 10 per second per key with a burst of 20, failed
// authentications 10 per minute per address with a burst of 20.
const (
	createPerHour  = 10
	createBurst    = 5
	ipPerSecond    = 20
	ipBurst        = 40
	keyPerSecond   = 10
	keyBurst       = 20
	authFailPerMin = 10
	authFailBurst  = 20
	secondsPerMin  = 60
	secondsPerHour = 3600
)

// Default rates.
var (
	DefaultCreateRate = Rate{PerSecond: float64(createPerHour) / secondsPerHour, Burst: createBurst}
	DefaultIPRate     = Rate{PerSecond: ipPerSecond, Burst: ipBurst}
	DefaultKeyRate    = Rate{PerSecond: keyPerSecond, Burst: keyBurst}
	// DefaultAuthFailRate is the default Config.AuthFailRate.
	DefaultAuthFailRate = Rate{PerSecond: float64(authFailPerMin) / secondsPerMin, Burst: authFailBurst}
)

// DefaultSeed returns two accounts in each of the three banks.
func DefaultSeed() []SeedAccount {
	labels := [...]string{"savings", "current"}
	var seed []SeedAccount
	for bank := range sandboxBanks {
		for _, l := range labels {
			seed = append(seed, SeedAccount{Bank: bank, Label: fmt.Sprintf("bank%d %s", bank+1, l), Opening: DefaultOpening})
		}
	}
	return seed
}

// withDefaults fills zero fields and validates the result.
func (c Config) withDefaults() (Config, error) {
	setDuration(&c.SandboxTTL, DefaultSandboxTTL)
	setDuration(&c.DefaultWait, DefaultWait)
	setDuration(&c.MaxWait, DefaultMaxWait)
	setDuration(&c.SubmitTimeout, DefaultSubmitTimeout)
	setDuration(&c.StoreTimeout, DefaultStoreTimeout)
	setDuration(&c.CleanupInterval, DefaultCleanupInterval)
	setInt(&c.SandboxesPerOrigin, DefaultSandboxesPerOrigin)
	setInt(&c.AccountsPerSandbox, DefaultAccountsPerSandbox)
	setInt(&c.PaymentsPerSandbox, DefaultPaymentsPerSandbox)
	setInt(&c.LimiterKeys, DefaultLimiterKeys)
	setInt(&c.CachedKeys, DefaultCachedKeys)
	if c.MaxBodyBytes <= 0 {
		c.MaxBodyBytes = DefaultMaxBodyBytes
	}
	setRate(&c.CreateRate, DefaultCreateRate)
	setRate(&c.IPRate, DefaultIPRate)
	setRate(&c.KeyRate, DefaultKeyRate)
	setRate(&c.AuthFailRate, DefaultAuthFailRate)
	if c.Seed == nil {
		c.Seed = DefaultSeed()
	}
	if len(c.Seed) > c.AccountsPerSandbox {
		return c, fmt.Errorf("api: %d seed accounts exceed the cap of %d", len(c.Seed), c.AccountsPerSandbox)
	}
	if c.DefaultWait > c.MaxWait {
		return c, fmt.Errorf("api: default wait %s exceeds the maximum %s", c.DefaultWait, c.MaxWait)
	}
	return c, nil
}

func setDuration(d *time.Duration, def time.Duration) {
	if *d <= 0 {
		*d = def
	}
}

func setInt(n *int, def int) {
	if *n <= 0 {
		*n = def
	}
}

func setRate(r *Rate, def Rate) {
	if r.PerSecond <= 0 || r.Burst <= 0 {
		*r = def
	}
}

// Repository calls a payment request makes one after another, each bounded
// by StoreTimeout. Before it takes its idempotency key: the API key lookup
// and the account check. While it holds the key: Begin, the payment cap,
// CreatePayment, the read-model sync, the payment load before and after the
// wait, and Complete.
const (
	storeCallsBeforeLock = 2
	storeCallsUnderLock  = 7
	// storeCallsOutsideExec are Begin and Complete, which bracket the
	// payment's execution.
	storeCallsOutsideExec = 2
)

// LockTimeout returns how long a payment request holds its idempotency key:
// the longest it can take from Begin to Complete, its protocol submit and
// its wait included. A retry may take the key over only after this, when
// the first request has certainly stopped working on it.
func (c Config) LockTimeout() time.Duration {
	c, _ = c.withDefaults()
	return c.SubmitTimeout + c.MaxWait + storeCallsUnderLock*c.StoreTimeout
}

// execTimeout bounds a payment's execution between Begin and Complete, so
// that the whole request fits within LockTimeout.
func (c Config) execTimeout() time.Duration {
	c, _ = c.withDefaults()
	return c.LockTimeout() - storeCallsOutsideExec*c.StoreTimeout
}

// WriteTimeout returns the smallest HTTP write timeout that lets the
// slowest request, a payment that waits the maximum time, answer: its
// calls before taking the idempotency key plus LockTimeout.
func (c Config) WriteTimeout() time.Duration {
	c, _ = c.withDefaults()
	return storeCallsBeforeLock*c.StoreTimeout + c.LockTimeout()
}
