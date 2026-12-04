# Contributing

Read this file, [docs/STATUS.md](docs/STATUS.md), [docs/PROTOCOL.md](docs/PROTOCOL.md),
and [docs/INVARIANTS.md](docs/INVARIANTS.md) before changing anything.
Reviewers enforce every rule below.

## Hard rules

1. **One codebase.** The protocol in `internal/core` is the only
   implementation. The simulator, CLI, WebAssembly build, and server all run
   it. Never reimplement protocol logic, in Go or in TypeScript.
2. **Determinism.** The same seed and configuration produce a byte-identical
   trace and state hash on every run, on every OS, natively and in WASM.
3. **Evidence, not claims.** Never weaken, skip, or delete a failing test or
   invariant to get a green build. Every number in the docs is produced by a
   committed command. A missed target is published with its measured value and
   the reason in `docs/STATUS.md`.
4. **Clocks affect liveness only.** No safety argument may depend on a
   clock. The simulator tests clock offsets up to 10 s, drift up to 5,000 ppm
   either way, and jumps of up to 5 s forwards or backwards (on average every
   1 to 6 s), together with protocol timeouts scaled down to 0.25% of their
   defaults (`internal/sim/profile.go`); larger skew, drift, and jumps are
   not tested.
5. **Plain public text.** README, docs, commit messages, code comments, and UI
   copy are plain and factual: no em dashes, no emojis, no marketing language.
   No credit to AI tools anywhere.

## Layout and dependency direction

```text
cmd/switchyard-sim/      CLI (composition root)
cmd/switchyard-server/   sandbox API binary (composition root)
cmd/switchyard-wasm/     js/wasm entry point (composition root)
cmd/internal/            composition shared by the binaries above
internal/core/           protocol contracts; subpackages ledger, bank, switching, psp, mutation, ordered
internal/memstore/       reference in-memory Storage
internal/groupcommit/    group commit shared by the runtime and the simulator
internal/sim/            simulator
internal/invariant/      incremental checkers and full-scan auditors
internal/trace/          binary trace encoder and state hash
internal/storagetest/    Storage conformance suite
internal/pgstore/        PostgreSQL Storage and migrations
internal/runtime/        production runtime
internal/api/            HTTP API
api/openapi.yaml         API contract, single source of truth
tools/detlint/           determinism analyzer
tools/gents/             TypeScript constant generator
web/                     React application
```

- `internal/core` imports nothing from `sim`, `invariant`, `trace`,
  `pgstore`, `runtime`, `api`, or `cmd`. depguard enforces this.
- Composition happens only under `cmd/`. Concrete types are injected through
  constructors.

## Determinism rules (`internal/core/**`, `internal/sim/**`, `internal/invariant/**`, `internal/trace/**`, `internal/groupcommit/**`)

Forbidden in non-test files: goroutines, channels, `select`, the packages
`sync`, `time`, `math/rand`, `crypto/rand`, `os`, `net`, `unsafe`,
`reflect`, floating-point types and literals, and ranging over a map. Use
`ordered.Keys` to iterate a map. A line that must break a rule carries a
`//detlint:allow <rule> <reason>` comment, and each one is listed in
`docs/STATUS.md`.

`tools/detlint` enforces these rules, and depguard enforces an import
allowlist (`.golangci.yml`). Both run in `make check`. Test files are exempt.

All randomness in the simulator comes from the in-repository PRNG
(`internal/sim`), split into independent streams per subsystem.

## Design

- Object-oriented design in idiomatic Go: types with methods, unexported
  state, polymorphism through interfaces, composition. Do not emulate
  inheritance.
- **Single responsibility.** Each package and type has one reason to change.
  The ledger knows postings, not messages. The switch knows its state
  machine, not the storage layout.
- **Open/closed.** A new storage backend, transport, fault, invariant, or
  observer is a new implementation; adding one does not edit existing code.
- **Liskov.** Every implementation of a contract passes the same conformance
  suite (`internal/storagetest` for Storage).
- **Interface segregation.** Small interfaces, declared where they are
  consumed. An interface with more than five methods needs an ADR.
- **Dependency inversion.** Core depends only on its own interfaces. No
  package-level singletons, no `init` side effects, no global mutable state.
- Distinct types for money and identifiers (`Paise`, `TxnID`, `AccountID`,
  `MsgID`, `NodeID`). States are enums with exhaustive switches (the
  `exhaustive` linter). No `any` (except as a generic constraint), no
  reflection, and no stringly typed states in core or sim.
- Errors are typed or sentinel values, wrapped with context
  (`fmt.Errorf("...: %w", err)`), inspected with `errors.Is` and `errors.As`.
  No panics for control flow.
- No duplication. A rule is written once. Shared behaviour is a shared type,
  a data-driven test, or generated code. No packages named `util`, `common`,
  `helpers`, or `misc`.

## Limits

| Limit | Value | Enforced by |
|---|---|---|
| function length | 60 lines | funlen |
| cognitive complexity | 15 | gocognit |
| control nesting | 3 levels | revive max-control-nesting |
| boolean parameters that switch behaviour | none | revive flag-parameter |
| magic numbers | none outside tests; use named configuration | mnd |
| duplicated blocks | 120 tokens | dupl |
| dead or commented-out code | none | unused, review |
| TODO | only with an entry in `docs/STATUS.md` | review |

Change a limit only with a written reason in this file.

## Hot path

The simulator's `check` mode targets zero heap allocations per event in
steady state. On the hot path: no closures that escape, no `fmt`, no
interface boxing of values, no maps that grow per event, no `[]byte` to
`string` conversions. `Batch`, `Message`, and `Event` are value types designed
for reuse. An allocation-budget test guards the achieved figure.

## TypeScript

- `strict` and `noUncheckedIndexedAccess` on, no `any`, ESLint with
  typescript-eslint strict and jsx-a11y.
- React function components are views only. Stateful engines are classes
  behind interfaces (`SimEngine`, `TraceDecoder`, `PlaybackController`,
  `TimelineRenderer`), injected into the views. No protocol or business logic
  in components.
- API types are generated from `api/openapi.yaml`. Enums and trace constants
  are generated by `tools/gents` into `web/src/gen/`. Never edit generated
  files by hand.

## Tests

- Table-driven unit tests for every state transition, including every late
  and duplicate message in every state.
- Property-based tests with `pgregory.net/rapid` for the ledger and the state
  machines.
- No sleeps, no wall clock, and no network in unit tests.
- Comments explain why, not what. Every exported Go symbol has a doc comment.

## Gates

| Command | Contents |
|---|---|
| `make check-fast` | gofmt, go vet, build (with and without the `mutation` tag). Under 60 s. |
| `make check` | `check-fast`, golangci-lint, detlint, all Go tests, the determinism test, a 60 s simulator smoke run with zero violations, and web typecheck, lint, tests, build, size budgets. |
| `make full` | `check` plus PostgreSQL conformance and parity (Docker), WASM parity under Node, Playwright, the reduced mutation table, benchmarks, and security scanners. |

Pinned Go tools install into `~/.cache/switchyard/bin` with `make tools`, a
location every worktree shares.

## Git

- Conventional Commits: `type(scope): imperative subject`, at most 72
  characters, for example `feat(sim): add asymmetric partitions`. A body that
  explains why whenever the reason is not obvious.
- One logical change per commit. Every commit builds and passes
  `make check-fast`.
- No `Co-Authored-By` or "Generated with" lines. The `commit-msg` hook in
  `scripts/hooks/` rejects them and subjects over 72 characters; install it
  once per clone with `make hooks`.
- History on `main` is linear: rebase, then fast-forward. Never rewrite
  commits already on `main`.
- Never commit build output (binaries, `dist`, `.wasm`), `node_modules`,
  secrets, `CLAUDE.md`, `OWNER_GUIDE.md`, or `.claude/`. Generated reports and
  golden files are committed.

## Dependencies

Prefer the standard library. Pin exact versions. Each third-party dependency
has a one-line justification in an ADR (`docs/adr/`). No web framework and no
ORM.
