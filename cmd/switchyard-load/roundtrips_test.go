package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// A read refused with 429 is sent again after Retry-After and counted as
// paced; a read refused otherwise counts as failed.
func TestReadAllPacesOnTooManyRequests(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/missing":
			w.WriteHeader(http.StatusNotFound)
		case calls.Add(1) == 1:
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer srv.Close()
	ids := []*identity{{http: srv.Client(), base: srv.URL}}
	failed, paced := readAll(context.Background(), ids, 2, func(*identity) string { return "/v1/accounts" })
	if failed != 0 || paced != 1 {
		t.Fatalf("readAll = %d failed, %d paced; want 0 failed, 1 paced", failed, paced)
	}
	failed, paced = readAll(context.Background(), ids, 1, func(*identity) string { return "/missing" })
	if failed != 1 || paced != 0 {
		t.Fatalf("readAll of a missing path = %d failed, %d paced; want 1 failed, 0 paced", failed, paced)
	}
}
