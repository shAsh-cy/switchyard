# Switchyard

**Live demo: <https://switchyard-2td.pages.dev>**. It runs entirely in your
browser; the sandbox API is not hosted.

**New to payment systems, Go or simulators?** Read
[docs/START_HERE.md](docs/START_HERE.md) first: it explains every idea and
walks you from setup to your first change.

Switchyard is a real-time payment switch in the style of UPI (India's Unified
Payments Interface), with fake money, whose correctness is shown by
deterministic simulation testing. A payment service provider (PSP), a switch,
and several banks exchange messages to move money between accounts.

Why that is hard: every message can be lost, duplicated, delayed or
reordered, and every node can crash in the middle of a write, or have a
write it thought had failed land after it restarted. A payment must still
end with money debited exactly once, or not at all, and with every party
agreeing on the outcome. Switchyard runs the same Go code in a simulator
that injects those faults into millions of seeded runs, replays any run
exactly from its seed, and checks eleven invariants on every event.

The same code runs in three places: the simulator, a sandbox server backed
by PostgreSQL, and your browser, compiled to WebAssembly.

![The recorder stopped on a caught bug: the yard, the verdict, and the steps that led to it](docs/images/freeze-frame-desktop.png)

The recorder draws one payment at a time as traffic on a railway
signalling panel, the yard. Each actor is a station whose signal shows
the payment's state there; each pair of actors that talk is joined by a
section with a track for requests and one for replies; each copy of a
message on the network is a car, so a lost, duplicated, delayed or
reordered message is a car of its own. The switch's state machine is
drawn as its points, and a bank's tombstone as a buffer stop that turns
a late request back. Every label uses the protocol's own names, and the
key beside the yard explains each mark.

## What to click first

1. **Watch a bug get caught.** The first button on the recorder plays a
   payment on a build with an injected bug: a bank answers a cancelled
   credit without leaving a tombstone, so its buffer stop stays open. A
   late copy of the Credit arrives after the payer's debit was voided,
   nothing turns it back, and money is created. The yard stops on the
   event where the atomicity invariant (I3) breaks and names the cause.
   **Same run without the bug** then opens the same seed at the same late
   Credit, which meets a locked buffer stop and moves no money.
2. **Hunt.** Pick an injected bug and start a search. The browser runs
   seeds on several workers until one breaks an invariant; open that seed
   in the recorder to watch it.
3. **Bugs** lists every injected bug, which invariant catches it, and how
   quickly. **Guide** explains the protocol and every part of the yard.

| The same run without the bug | On a phone |
|---|---|
| ![The late Credit meets a locked buffer stop and is refused](docs/images/without-bug-desktop.png) | ![The phone's yard, vertical, at the alarm](docs/images/yard-phone.png) |

## What the evidence is

| Claim | Evidence | Command |
|---|---|---|
| Eleven invariants hold for unmutated code | 1,000,000 seeds with random fault mixes, no violation (28.9 billion events, about 319 simulated days), recorded in [web/src/gen/soak.json](web/src/gen/soak.json) | `switchyard-sim search --count 1000000 --start 100000000001 --profile swarm` |
| The checkers catch realistic bugs | 18 of 19 injected bugs detected in 20 of 20 searches; the undetected one (M01) is an equivalent mutation, explained in [ADR 0017](docs/adr/0017-keep-the-bank-inbox.md) | `make mutation-table`, see [docs/MUTATIONS.md](docs/MUTATIONS.md) |
| The simulator finds real bugs | a late-write bug in the storage contract, found and fixed | [docs/FOUND_BUGS.md](docs/FOUND_BUGS.md) |
| Runs are deterministic | byte-identical traces and state hashes across runs, natively and in WebAssembly, and golden hashes checked on Linux, macOS and Windows | `make determinism`, `make wasm-parity` |
| Production storage behaves like the simulated one | identical traces with the simulator's log, an in-memory store, and PostgreSQL under crash-before-commit faults | `make pg-parity` |
| Performance | simulator, API latency and throughput, browser load times, each with its command and machine | [docs/STATUS.md](docs/STATUS.md), [docs/BENCHMARKS.md](docs/BENCHMARKS.md) |

Every number in the docs is produced by a committed command, recorded next to
it. [docs/STATUS.md](docs/STATUS.md) lists the claims, the evidence, the
measured numbers and the known limitations.

## Quick start

Requirements: Go 1.27, Node 26 with npm, and optionally PostgreSQL 16
(`scripts/install-local-postgres.sh` installs it under your home directory
without root; Docker also works).

```sh
make tools          # pinned linters and scanners
make web-install    # web dependencies from the lockfile
make hooks          # commit-msg hook
make check-fast     # format, vet, build
```

Run the simulator:

```sh
make sim SEED=42                                      # one seed, every invariant checked
go run ./cmd/switchyard-sim search --duration 60s     # many seeds in parallel
go run -tags mutation ./cmd/switchyard-sim run --seed 2 --mutations M05   # an injected bug
go run ./cmd/switchyard-sim replay --seed 42          # the timeline of a seed
```

Run the web app (Recorder, Hunt, Bugs, Sandbox, Guide):

```sh
make wasm           # build the simulator for the browser
cd web && npm run dev
```

Run the sandbox server and the web app together, with a throwaway PostgreSQL
cluster:

```sh
make dev
```

Or the server alone (in-memory storage without `SWITCHYARD_DATABASE_URL`;
see `.env.example` for every setting):

```sh
go run ./cmd/switchyard-server serve -dev
go run ./cmd/switchyard-server audit      # verify every bank's journal chain
```

## How it works

A payment moves through three kinds of actors. The PSP accepts a client's
payment with an idempotency key. The switch reserves the amount at the
payer's bank, credits the payee's bank, then commits the debit, or voids it
if the credit fails. Once the credit is posted the outcome is decided, so
the switch reports the payment completed then, and the debit's commit
follows. Banks keep a double-entry ledger with a hash-chained
journal. Every actor is a serial state machine that writes its state, outbox,
inbox, and ledger postings in one atomic batch, so a crash at any point
leaves either all of a step or none of it. Messages carry derived ids, so
retries are deduplicated; tombstones make late requests harmless.

The simulator runs all actors on one thread with a seeded random source,
a virtual clock, a lossy and reordering network, and a write-ahead log that
can crash before, during, or after a write, or let a write land after the
node restarted. A run goes through fault, heal, drain, and audit phases.
Invariant checkers watch every event; full-scan auditors check the final
state, including state rebuilt from storage.

Read [docs/PROTOCOL.md](docs/PROTOCOL.md) for the protocol,
[docs/INVARIANTS.md](docs/INVARIANTS.md) for the invariants,
[docs/DESIGN.md](docs/DESIGN.md) for why simulation results transfer to
production, and [docs/adr/](docs/adr/) for the decisions.

| A story in the recorder | Bug gallery |
|---|---|
| ![A Credit that never arrives, mid-story](docs/images/recorder-desktop.png) | ![Bug gallery](docs/images/bugs-desktop.png) |

## Repository layout

| Path | Contents |
|---|---|
| `internal/core` | protocol actors (psp, switching, bank, ledger) and their contracts |
| `internal/sim` | the deterministic simulator |
| `internal/invariant` | invariant checkers and auditors |
| `internal/trace` | the binary trace format |
| `internal/runtime`, `internal/pgstore`, `internal/api` | production runtime, PostgreSQL storage, sandbox API |
| `cmd/switchyard-sim` | simulator CLI |
| `cmd/switchyard-server` | sandbox server |
| `cmd/switchyard-wasm` | WebAssembly entry point for the browser |
| `cmd/switchyard-load` | load and retry-storm benchmark client |
| `web/` | React web app |
| `api/openapi.yaml` | sandbox API contract |
| `docs/` | specifications, evidence, decisions |

## Limits

- The live demo is the browser app only. The sandbox API runs locally
  (`make dev`).
- One injected bug (M01, the bank skipping its inbox deduplication) is not
  detected, because other state already refuses a second apply
  ([ADR 0017](docs/adr/0017-keep-the-bank-inbox.md)).
- Settled records are pruned only when a retention window is set, which
  the deployment leaves off, and performance figures come from one
  shared developer machine.

[docs/STATUS.md](docs/STATUS.md) lists every known limitation.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). `make check` is the merge gate and
`make full` the main-branch gate. Security reports: see
[SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).
