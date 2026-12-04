package api

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// ipv6ClientBits is the prefix length that identifies one IPv6 client: a
// single host usually controls a whole /64.
const ipv6ClientBits = 64

// clientAddr returns the rate-limit key of the request's client: an IPv4
// address, or the /64 prefix of an IPv6 address.
//
// With Config.TrustedProxyHops = 0 it is the connection's remote address,
// and X-Forwarded-For is ignored, since any client can send it. With n > 0
// the server must be reachable only through n reverse proxies, each of
// which appends the address it received the connection from to
// X-Forwarded-For. The last n-1 entries are then those proxies, and the
// entry before them, the rightmost one no proxy of ours can have been told
// by the client, is the client. If the header has fewer entries or one
// that is not an address, the remote address is used, which puts such
// requests in their proxy's bucket rather than trusting them.
func (s *Server) clientAddr(r *http.Request) string {
	remote := remoteHost(r)
	if hops := s.cfg.TrustedProxyHops; hops > 0 {
		if a, ok := forwardedClient(r.Header.Values("X-Forwarded-For"), hops); ok {
			return clientKey(a)
		}
	}
	a, err := netip.ParseAddr(remote)
	if err != nil {
		return remote
	}
	return clientKey(a)
}

// forwardedClient returns the hops-th entry from the right of the
// X-Forwarded-For list, which may span several header lines.
func forwardedClient(lines []string, hops int) (netip.Addr, bool) {
	var entries []string
	for _, l := range lines {
		for e := range strings.SplitSeq(l, ",") {
			entries = append(entries, strings.TrimSpace(e))
		}
	}
	if len(entries) < hops {
		return netip.Addr{}, false
	}
	a, err := netip.ParseAddr(entries[len(entries)-hops])
	if err != nil {
		return netip.Addr{}, false
	}
	return a, true
}

// clientKey keys IPv4 clients (including IPv4-mapped IPv6) by address and
// IPv6 clients by /64.
func clientKey(a netip.Addr) string {
	a = a.Unmap().WithZone("")
	if a.Is4() {
		return a.String()
	}
	p, err := a.Prefix(ipv6ClientBits)
	if err != nil {
		return a.String()
	}
	return p.String()
}

// remoteHost returns the host part of the connection's remote address.
func remoteHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
