package runtime

import (
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"
	"hash"
	"sync"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// MinRootKeySize is the smallest accepted root link key, in bytes.
const MinRootKeySize = 32

// ErrShortKey reports a root key shorter than MinRootKeySize.
var ErrShortKey = errors.New("runtime: root link key too short")

// linkLabel domain-separates link key derivation from any other use of the
// root key.
const linkLabel = "switchyard link key v1"

// LinkAuth is the core.Authenticator of the server. Each directed link
// From->To has its own key, HMAC-SHA-256(root, label || From || To), and a
// message's Tag is HMAC-SHA-256(link key, encoded body). There is no
// timestamp window: replays are harmless because every handler is
// idempotent.
//
// Every message is sealed once and verified once, so the keyed HMAC
// states are kept for reuse, one pool per link, rather than built for each
// message.
type LinkAuth struct {
	keys [core.MaxNodes][core.MaxNodes][sha256.Size]byte
	macs [core.MaxNodes][core.MaxNodes]sync.Pool
}

// linkMAC is a reusable HMAC state of one link with the buffers a tag
// needs, so that computing one allocates nothing.
type linkMAC struct {
	h    hash.Hash
	body [core.BodySize]byte
	sum  [sha256.Size]byte
}

// NewLinkAuth derives every link key from root.
func NewLinkAuth(root []byte) (*LinkAuth, error) {
	if len(root) < MinRootKeySize {
		return nil, ErrShortKey
	}
	a := &LinkAuth{}
	for from := range core.MaxNodes {
		for to := range core.MaxNodes {
			mac := hmac.New(sha256.New, root)
			mac.Write([]byte(linkLabel))
			mac.Write([]byte{byte(from), byte(to)})
			copy(a.keys[from][to][:], mac.Sum(nil))
			key := a.keys[from][to][:]
			a.macs[from][to].New = func() any { return &linkMAC{h: hmac.New(sha256.New, key)} }
		}
	}
	return a, nil
}

func (a *LinkAuth) tag(m *core.Message) ([core.TagSize]byte, bool) {
	var tag [core.TagSize]byte
	if int(m.From) >= core.MaxNodes || int(m.To) >= core.MaxNodes {
		return tag, false
	}
	pool := &a.macs[m.From][m.To]
	lm, _ := pool.Get().(*linkMAC)
	lm.h.Reset()
	lm.h.Write(m.AppendBody(lm.body[:0]))
	copy(tag[:], lm.h.Sum(lm.sum[:0]))
	pool.Put(lm)
	return tag, true
}

// Seal sets m.Tag for the link m.From -> m.To. A message whose nodes are out
// of range gets a zero tag, which never verifies.
func (a *LinkAuth) Seal(m *core.Message) {
	tag, _ := a.tag(m)
	m.Tag = tag
}

// Verify returns an error wrapping core.ErrAuth unless m.Tag is valid for
// m.From -> m.To. The comparison is constant time.
func (a *LinkAuth) Verify(m *core.Message) error {
	tag, ok := a.tag(m)
	if !ok || !hmac.Equal(tag[:], m.Tag[:]) {
		return fmt.Errorf("runtime: %s from %s to %s: %w", m.Kind, m.From, m.To, core.ErrAuth)
	}
	return nil
}
