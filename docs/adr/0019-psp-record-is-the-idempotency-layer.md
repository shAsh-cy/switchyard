# 0019 The PSP record is the only idempotency layer

Status: accepted; implemented in the server (`internal/api`; pgrepo migration 002 drops `api_idempotency`).

Context: a payment request is made idempotent twice.

1. The API lease (`internal/api`, `IdempotencyRepo` in memrepo and
   pgrepo). `Begin` inserts a row per (API key, `Idempotency-Key`) with the
   SHA-256 fingerprint of the canonical body and a lock until
   `LockedUntil`, a wall-clock time. A repeat gets the stored response
   (`BeginReplay`), 422 for another body (`BeginMismatch`), 409 while the
   lock holds (`BeginInFlight`), or 409 when another API key's key has the
   same 64-bit hash (`BeginCollision`). After the lock expires, or after
   `Release` when the client went away, a repeat takes the row over and
   runs the payment again.
2. The PSP record (`internal/core/psp`, docs/PROTOCOL.md §6). The PSP
   keeps one record per 64-bit `IdemKey` (a keyed hash of the API key ID
   and the `Idempotency-Key`) with a 64-bit fingerprint and the `TxnID` it
   allocated, persisted before `Pay` is sent. The same fingerprint gets the
   current status of the same transaction; another gets `REJECTED`.

The simulator runs the PSP record under every fault, with a workload that
sends exact duplicates while the first is in flight, reuses keys with other
bodies, and re-sends unanswered requests with the same key; I6 checks one
transaction and one terminal result per key. The lease runs only in the
server. Its takeover depends on a wall clock, which CONTRIBUTING rule 4
forbids for safety, and the server already does not rely on it for safety:
a takeover after expiry or `Release` sends a second `ClientPay` with the
same key, and the PSP record is what keeps that from paying twice
(`idempotent` in `internal/api/payments.go` says so).

What the lease adds beyond the PSP record is therefore only presentation:
a byte-identical replay of the first response, a 409 while the first
request runs, and a 256-bit instead of a 64-bit fingerprint comparison.

Decision: collapse the two layers into the PSP record. The API keeps no
idempotency state:

- `POST /v1/payments` validates and authorises the request as now and then
  sends `ClientPay` on every request, repeats included. The PSP's answer
  decides the response: `REJECTED` (`IDEMPOTENCY_MISMATCH`) is 422
  `idempotency_key_mismatch`; a transaction the PSP started for this
  request answers as a new payment; a transaction from an existing record
  answers with `Idempotent-Replayed: true`. Either way the body is the
  payment's state after waiting up to `wait`, as for a new payment.
- Concurrent requests with one key wait on the same transaction and answer
  the same payment. There is no 409 for a key in flight.
- `IdempotencyRepo` (`Begin`, `Complete`, `Release`), its table, the lock
  and `LockTimeout`, stored responses, and the outcomes `BeginInFlight`
  and `BeginCollision` are removed. api/openapi.yaml drops the 409
  response of `createPayment` and the `idempotency_key_in_use` code, and
  states the replay semantics below.
- The sandbox payment cap is checked only for a key the PSP does not know,
  so that a repeat of an existing payment is answered even when the
  sandbox is at its cap.

Replay semantics after the change: a repeat returns the same payment (same
ID, payer, payee, amount, scenario). Its status may have moved from
`PENDING` to a terminal status since the first response; a terminal status
never changes (I5). This is exactly what I6 checks in every simulated run.

Hash collisions: the PSP compares 64-bit values. The `IdemKey` is an HMAC
under the server's secret, so a client cannot choose keys that collide.
Two keys of different sandboxes that collide still differ in fingerprint,
because the fingerprint covers payer and payee and every account belongs
to one sandbox; the second request is refused with 422, not answered with
the other sandbox's payment. A collision of both the key and the
fingerprint has a probability of about 2^-64 per pair of requests;
docs/THREAT_MODEL.md records it as a residual risk.

Why not simulate the lease instead: it is implemented twice, in Go
(memrepo) and in SQL (pgrepo), neither of which the simulator can run, so
simulating it means writing a third, simulated implementation (CONTRIBUTING
hard rule 1); its takeover is clock-driven, so the property it adds could
only be a liveness one; and keeping it leaves production-only code on the
path of every payment. Collapsing removes that code and leaves the server
relying on exactly the record the simulator checks.

Costs:

- No byte-identical replay. Clients that compare a replayed body with the
  first one must expect the status to advance.
- No 409 for a key in flight; a repeat waits like the first request.
- Every repeat is a `ClientPay` to the PSP and counts against admission
  (429 when its mailbox is at the limit), where a stored replay was one
  database read.
- Two database writes per payment fewer (`Begin` and `Complete`).

Implementation notes:

- Requests with one key can now run at the same time, so the runtime's
  `Client` hands a request only the `Pay` and replies that carry its own
  fingerprint, and scenario payees are registered by key and fingerprint
  with a count of the requests waiting on them. A concurrent request with
  another body can neither answer with the payment nor give it its
  scenario.
- A repeat that reaches the API while the PSP is still committing the
  first request sees the same `Pay` as the first request and may answer
  without `Idempotent-Replayed`; it answers with the same payment.
- The cap check asks the PSP with `ClientStatus` only when the sandbox is
  at its cap.
