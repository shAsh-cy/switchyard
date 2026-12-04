package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func fixedNow() time.Time { return time.Unix(0, 0) }

func TestClientAddr(t *testing.T) {
	cases := []struct {
		name   string
		hops   int
		remote string
		xff    []string
		want   string
	}{
		{"no proxy ignores the header", 0, "203.0.113.9:4000", []string{"198.51.100.1"}, "203.0.113.9"},
		{"one proxy takes the rightmost entry", 1, "10.0.0.2:4000", []string{"198.51.100.1, 192.0.2.7"}, "192.0.2.7"},
		{"a forged left entry is ignored", 1, "10.0.0.2:4000", []string{"1.1.1.1", "192.0.2.7"}, "192.0.2.7"},
		{"two proxies skip the inner one", 2, "10.0.0.2:4000", []string{"1.1.1.1, 192.0.2.7, 10.0.0.9"}, "192.0.2.7"},
		{"a short header falls back to the peer", 2, "10.0.0.2:4000", []string{"192.0.2.7"}, "10.0.0.2"},
		{"a missing header falls back to the peer", 1, "10.0.0.2:4000", nil, "10.0.0.2"},
		{"a malformed entry falls back to the peer", 1, "10.0.0.2:4000", []string{"192.0.2.7, junk"}, "10.0.0.2"},
		{"IPv6 is keyed by /64", 0, "[2001:db8:1:2:aaaa::1]:4000", nil, "2001:db8:1:2::/64"},
		{"forwarded IPv6 is keyed by /64", 1, "10.0.0.2:4000", []string{"2001:db8:1:2:bbbb::7"}, "2001:db8:1:2::/64"},
		{"IPv4-mapped IPv6 is IPv4", 0, "[::ffff:192.0.2.7]:4000", nil, "192.0.2.7"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := &Server{cfg: Config{TrustedProxyHops: c.hops}}
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.RemoteAddr = c.remote
			for _, v := range c.xff {
				r.Header.Add("X-Forwarded-For", v)
			}
			if got := s.clientAddr(r); got != c.want {
				t.Fatalf("clientAddr = %q, want %q", got, c.want)
			}
		})
	}
}

// TestIPv6NeighboursShareABucket checks that addresses of one /64 draw
// from one rate-limit bucket.
func TestIPv6NeighboursShareABucket(t *testing.T) {
	s := &Server{perIP: newLimiter(Rate{PerSecond: 1, Burst: 1}, 10, fixedNow)}
	for i, remote := range []string{"[2001:db8::1]:1", "[2001:db8::2]:1"} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = remote
		if ok, _ := s.perIP.allow(s.clientAddr(r)); ok != (i == 0) {
			t.Fatalf("request %d from %s allowed = %v", i, remote, ok)
		}
	}
}
