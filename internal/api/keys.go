package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"strings"
	"sync"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// API key layout: sk_sbx_<key id>_<secret>, with a 64-bit key ID and a
// 256-bit secret, both lowercase hex (ADR 0010).
const (
	keyPrefix     = "sk_sbx_"
	keyIDBytes    = 8
	keySecretSize = 32
	// MinPepperSize is the smallest accepted pepper, in bytes.
	MinPepperSize = 32
)

// Domain-separation labels for every keyed digest made with the pepper.
const (
	labelKey    = "switchyard api key v1\x00"
	labelOrigin = "switchyard origin v1\x00"
	labelIdem   = "switchyard idempotency v1\x00"
)

// secrets holds the pepper and computes every keyed digest of the API.
// Every request computes at least one, so the keyed HMAC states are kept
// for reuse.
type secrets struct {
	pepper []byte
	states *sync.Pool
}

func newSecrets(pepper []byte) secrets {
	s := secrets{pepper: pepper, states: &sync.Pool{}}
	s.states.New = func() any { return &macState{h: hmac.New(sha256.New, pepper)} }
	return s
}

// macState is a reusable HMAC state keyed by the pepper, with the buffers
// a digest needs.
type macState struct {
	h   hash.Hash
	msg []byte
	sum [sha256.Size]byte
}

// mac returns the HMAC-SHA-256 of label followed by parts under the
// pepper.
func mac[T string | []byte](s secrets, label string, parts ...T) [sha256.Size]byte {
	st, _ := s.states.Get().(*macState)
	st.msg = append(st.msg[:0], label...)
	for _, p := range parts {
		st.msg = append(st.msg, p...)
	}
	st.h.Reset()
	st.h.Write(st.msg)
	var out [sha256.Size]byte
	copy(out[:], st.h.Sum(st.sum[:0]))
	s.states.Put(st)
	return out
}

// newKey draws a key ID and secret from rnd. It returns the token shown to
// the client once and the stored record.
func (s secrets) newKey(rnd io.Reader, sandbox core.TenantID) (string, KeyRecord, error) {
	var id [keyIDBytes]byte
	var secret [keySecretSize]byte
	if _, err := io.ReadFull(rnd, id[:]); err != nil {
		return "", KeyRecord{}, fmt.Errorf("api: key id: %w", err)
	}
	if _, err := io.ReadFull(rnd, secret[:]); err != nil {
		return "", KeyRecord{}, fmt.Errorf("api: key secret: %w", err)
	}
	keyID := hex.EncodeToString(id[:])
	token := keyPrefix + keyID + "_" + hex.EncodeToString(secret[:])
	return token, KeyRecord{ID: keyID, Sandbox: sandbox, MAC: mac(s, labelKey, secret[:])}, nil
}

// parseToken splits a token into its key ID and secret.
func parseToken(token string) (string, []byte, bool) {
	rest, ok := strings.CutPrefix(token, keyPrefix)
	if !ok {
		return "", nil, false
	}
	keyID, secretHex, ok := strings.Cut(rest, "_")
	if !ok || len(keyID) != 2*keyIDBytes || len(secretHex) != 2*keySecretSize {
		return "", nil, false
	}
	if _, err := hex.DecodeString(keyID); err != nil || strings.ToLower(keyID) != keyID {
		return "", nil, false
	}
	secret, err := hex.DecodeString(secretHex)
	if err != nil {
		return "", nil, false
	}
	return keyID, secret, true
}

// verify compares the secret's MAC with the stored one in constant time.
func (s secrets) verify(k KeyRecord, secret []byte) bool {
	got := mac(s, labelKey, secret)
	return hmac.Equal(got[:], k.MAC[:])
}

// origin returns the stored digest of a client IP address.
func (s secrets) origin(ip string) string {
	d := mac(s, labelOrigin, ip)
	return hex.EncodeToString(d[:keyIDBytes*2])
}

// idemHash maps (API key ID, Idempotency-Key) to the PSP's 64-bit IdemKey.
// It is never 0, which the runtime reserves for "no key".
func (s secrets) idemHash(keyID, key string) core.IdemKey {
	d := mac(s, labelIdem, keyID, "\x00", key)
	h := binary.BigEndian.Uint64(d[:8])
	if h == 0 {
		h = 1
	}
	return core.IdemKey(h)
}
