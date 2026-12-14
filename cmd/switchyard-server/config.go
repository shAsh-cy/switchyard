package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Environment variables (see .env.example).
const (
	envDatabaseURL = "SWITCHYARD_DATABASE_URL"
	envMigrateURL  = "SWITCHYARD_MIGRATE_DATABASE_URL"
	envPepper      = "SWITCHYARD_KEY_PEPPER"
	envLinkKey     = "SWITCHYARD_LINK_KEY"
	envAddr        = "SWITCHYARD_ADDR"
	envWebOrigin   = "SWITCHYARD_WEB_ORIGIN"
	envProxyHops   = "SWITCHYARD_TRUSTED_PROXY_HOPS"
	envStageTiming = "SWITCHYARD_STAGE_TIMING"
	envRetention   = "SWITCHYARD_RETENTION"
	defaultAddr    = ":8080"
	// minRetention bounds SWITCHYARD_RETENTION from below: the window must
	// outlast every retry, poll, and restart (docs/adr/0021).
	minRetention = time.Hour
	// maxProxyHops bounds SWITCHYARD_TRUSTED_PROXY_HOPS; no deployment
	// puts more reverse proxies in front of the server.
	maxProxyHops = 4
	// devSecretSize is the size of the secrets generated in dev mode.
	devSecretSize = 32
)

// secretMode says what to do when a secret is not set.
type secretMode uint8

const (
	// requireSecrets refuses to start without them (production).
	requireSecrets secretMode = iota
	// generateSecrets generates missing ones for this process (-dev).
	generateSecrets
)

// errMissingSecret reports a required secret that is not set.
var errMissingSecret = errors.New("required secret not set")

// config is the server configuration. It comes only from the environment.
// Its secrets are never logged.
type config struct {
	Addr        string
	DatabaseURL string
	// MigrateURL, if set, connects as the schema owner to apply the
	// migrations at start; DatabaseURL then connects as an application
	// role that need not own the tables (docs/DEPLOY.md). If empty,
	// DatabaseURL applies them.
	MigrateURL string
	WebOrigin  string
	// ProxyHops is api.Config.TrustedProxyHops.
	ProxyHops int
	Pepper    []byte
	LinkKey   []byte
	// StageTiming makes POST /v1/payments answer with a Server-Timing
	// header that breaks the request down by stage (switchyard-load sets
	// it). Off unless SWITCHYARD_STAGE_TIMING is 1.
	StageTiming bool
	// Retention is core.Config.Retention: how long a settled payment's
	// records are kept after the last message about it. Zero, the default,
	// keeps them for ever.
	Retention time.Duration
	// Dev reports that the -dev flag was given, so missing secrets were
	// generated for this process.
	Dev bool
}

// loadConfig reads the configuration through getenv. With requireSecrets it
// refuses to start unless both secrets are set; with generateSecrets it
// generates any that are missing, valid for this process only.
func loadConfig(getenv func(string) string, mode secretMode) (config, error) {
	c := config{
		Addr:        getenv(envAddr),
		DatabaseURL: getenv(envDatabaseURL),
		MigrateURL:  getenv(envMigrateURL),
		WebOrigin:   getenv(envWebOrigin),
		StageTiming: strings.TrimSpace(getenv(envStageTiming)) == "1",
	}
	if c.Addr == "" {
		c.Addr = defaultAddr
	}
	var err error
	if c.ProxyHops, err = proxyHops(getenv(envProxyHops)); err != nil {
		return c, err
	}
	if c.Retention, err = retention(getenv(envRetention)); err != nil {
		return c, err
	}
	if c.Pepper, err = secret(getenv, envPepper, api.MinPepperSize, mode); err != nil {
		return c, err
	}
	if c.LinkKey, err = secret(getenv, envLinkKey, runtime.MinRootKeySize, mode); err != nil {
		return c, err
	}
	c.Dev = mode == generateSecrets
	return c, nil
}

// proxyHops parses SWITCHYARD_TRUSTED_PROXY_HOPS: empty means 0, no proxy
// is trusted.
func proxyHops(v string) (int, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > maxProxyHops {
		return 0, fmt.Errorf("%s: must be an integer from 0 to %d", envProxyHops, maxProxyHops)
	}
	return n, nil
}

// retention parses SWITCHYARD_RETENTION: empty or 0 turns pruning off;
// otherwise a Go duration of at least minRetention.
func retention(v string) (time.Duration, error) {
	v = strings.TrimSpace(v)
	if v == "" || v == "0" {
		return 0, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < minRetention {
		return 0, fmt.Errorf("%s: must be 0 or a duration of at least %s", envRetention, minRetention)
	}
	return d, nil
}

func secret(getenv func(string) string, name string, minSize int, mode secretMode) ([]byte, error) {
	v := strings.TrimSpace(getenv(name))
	if v == "" {
		if mode != generateSecrets {
			return nil, fmt.Errorf("%s: %w (give -dev to generate one for local use)", name, errMissingSecret)
		}
		b := make([]byte, devSecretSize)
		_, _ = rand.Read(b) // never fails (Go 1.24+)
		return b, nil
	}
	b, err := hex.DecodeString(v)
	if err != nil {
		return nil, fmt.Errorf("%s: must be hex encoded", name)
	}
	if len(b) < minSize {
		return nil, fmt.Errorf("%s: must be at least %d bytes", name, minSize)
	}
	return b, nil
}
