// Package apitest checks HTTP responses against the API contract,
// api/openapi.yaml, for tests of the API handler and of the composed
// server.
package apitest

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/legacy"
)

// Contract validates responses against an OpenAPI document. It is safe for
// concurrent use.
type Contract struct {
	router routers.Router
}

// LoadContract loads and indexes the OpenAPI document at path.
func LoadContract(path string) (*Contract, error) {
	doc, err := openapi3.NewLoader().LoadFromFile(path)
	if err != nil {
		return nil, fmt.Errorf("apitest: load %s: %w", path, err)
	}
	router, err := legacy.NewRouter(doc)
	if err != nil {
		return nil, fmt.Errorf("apitest: route %s: %w", path, err)
	}
	return &Contract{router: router}, nil
}

// Check validates the response rec to req: its status, headers, and body.
// A request that matches no operation of the document is not checked.
func (c *Contract) Check(req *http.Request, rec *httptest.ResponseRecorder) error {
	route, params, err := c.router.FindRoute(req)
	if err != nil {
		return nil // not an operation of the spec: nothing to validate against
	}
	in := &openapi3filter.ResponseValidationInput{
		RequestValidationInput: &openapi3filter.RequestValidationInput{Request: req, PathParams: params, Route: route,
			Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc}},
		Status:  rec.Code,
		Header:  rec.Header(),
		Body:    io.NopCloser(bytes.NewReader(rec.Body.Bytes())),
		Options: &openapi3filter.Options{IncludeResponseStatus: true, MultiError: true},
	}
	if err := openapi3filter.ValidateResponse(context.Background(), in); err != nil {
		return fmt.Errorf("%s %s -> %d violates the contract: %w", req.Method, req.URL.Path, rec.Code, err)
	}
	return nil
}
