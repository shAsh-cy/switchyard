package runtime

import (
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"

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
type LinkAuth struct {
	keys [core.MaxNodes][core.MaxNodes][sha256.Size]byte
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
		}
	}
	return a, nil
}

func (a *LinkAuth) tag(m *core.Message) ([core.TagSize]byte, bool) {
	var tag [core.TagSize]byte
	if int(m.From) >= core.MaxNodes || int(m.To) >= core.MaxNodes {
		return tag, false
	}
	mac := hmac.New(sha256.New, a.keys[m.From][m.To][:])
	var body [core.BodySize]byte
	mac.Write(m.AppendBody(body[:0]))
	copy(tag[:], mac.Sum(nil))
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
