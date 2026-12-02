// Package core holds the Switchyard protocol contracts: identifiers, money,
// messages and their binary codec, state enums, typed errors, and the small
// interfaces through which actors reach the outside world (Clock, Rand,
// Network, Storage, Observer, IDSource, Authenticator).
//
// The protocol implementations live in subpackages (ledger, bank, switching,
// psp). They depend only on this package. Concrete environments (the
// simulator, the PostgreSQL runtime, the browser build) are injected from
// cmd/. Nothing in core may import the simulator, the runtime, or any I/O
// package; tools/detlint enforces this together with the determinism rules
// listed in CONTRIBUTING.md.
package core
