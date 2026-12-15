# Threat model

Scope: the public sandbox (static web app, `switchyard-server`, its
PostgreSQL database) and the repository's supply chain. All money is fake, so
the assets below are about integrity of the demonstration, availability of a
free-tier service, and not becoming a tool for attacking others.

## Assets

| Asset | Why it matters |
|---|---|
| Ledger integrity | The project's claim is that money is never created or destroyed. A sandbox ledger that can be corrupted through the API would contradict it. |
| Tenant isolation | One visitor must not read or move another visitor's sandbox accounts. |
| API keys and the key pepper | A leaked pepper lets an attacker test guessed keys offline; a leaked key gives access to one sandbox. |
| Link keys | Root key for the HMAC on messages between actors. |
| Availability | The free-tier server has little CPU, memory, and database capacity. |
| Repository and build | A compromised dependency or action could ship malicious code to anyone who runs the project. |
| Visitors' browsers | The web app runs WebAssembly and renders user-influenced data. |

## Trust boundaries

1. Internet to the static site (Cloudflare Pages). Static files only.
2. Internet to the API (`switchyard-server` on Render). Untrusted input.
3. API handlers to the in-process actors. The API is trusted code but must
   not be able to bypass protocol rules; banks re-check tenant ownership.
4. Actors to each other over the in-process transport. Authenticated per
   link with HMAC-SHA-256, so a bug that injects a forged message is
   detected even though the transport is in-process.
5. Server to PostgreSQL (Neon). TLS with `sslmode=verify-full`, which
   checks the server's certificate and host name; credentials from the
   environment.
6. Developer machine and CI to the dependency registries (Go proxy, npm,
   GitHub Actions).

## Attacker capabilities

- Anonymous internet clients: send arbitrary HTTP requests at volume, from
  many IPs, with malformed bodies, oversized bodies, and slow connections.
- A visitor with a valid sandbox key: tries to reach other tenants' accounts
  or payments, replays requests, reuses idempotency keys with different
  bodies, races concurrent requests with the same key.
- A party who obtains a read-only database dump.
- A compromised upstream package or action version.

Out of scope: a compromised hosting provider, a malicious maintainer, and
physical attacks.

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| Key theft from the database | Keys are 256-bit random secrets stored as key id plus HMAC-SHA-256 under a pepper held only in the environment (ADR 0010). Constant-time comparison. Keys are shown once. |
| Brute-forcing keys | 256-bit secrets. Each failed authentication takes a token from a per-address bucket (10 per minute, burst 20); an address with an empty bucket gets 429 before its key is checked. |
| Cross-tenant access | Every row is scoped by sandbox id. The API authorises that both accounts belong to the caller's sandbox, and the bank refuses a reserve or credit whose tenant differs from the account's. |
| Double spend through retries | The PSP record is the only idempotency layer (ADR 0019): the key is an HMAC of the API key ID and the `Idempotency-Key` under the server secret, stored with a 64-bit fingerprint of the request before `Pay` is sent. The same key and body answer the same payment, with `Idempotent-Replayed: true` once the record exists; another body is 422; concurrent repeats wait on the same payment. The simulator checks this record under every fault (I6), and the protocol is idempotent end to end (I2). Residual risk: a collision of both the 64-bit key and the 64-bit fingerprint, about 2^-64 per pair of requests; keys cannot be chosen to collide, because they are keyed hashes. |
| Forged or tampered actor messages | Per-link HMAC-SHA-256 via the `Authenticator` interface; failures are dropped and observed. No timestamp window, because replays are harmless (every handler is idempotent) and a window would make liveness depend on clocks. |
| Ledger tampering after the fact | Each bank's journal is a SHA-256 hash chain: every record names the hash of the one before, and the bank's stored head names the last. A trigger rejects UPDATE, DELETE, and TRUNCATE on the journal. Deployed as in docs/DEPLOY.md, the server runs as a role that owns no table and holds only SELECT and INSERT on the journal (`deploy/app-role.sql`); migrations run as the owner. `switchyard-server audit` checks, in one database snapshot, that each chain is intact, that the head names its last record, and that every stored balance equals what the journal's postings give. What this does not prove: the chain is not keyed and its head is not anchored outside the database, so anyone who can write the database as the application role can append correctly chained postings with matching balances, and the owner can drop the trigger and rewrite the whole chain consistently. The audit detects corruption and edits that do not recompute the chain, not a forgery by a party with write access. |
| SQL injection | Parameterised SQL only; no string-built queries. |
| Malformed or hostile input | Strict JSON decoding that rejects unknown fields, body size caps, bounded amounts and string lengths, validated identifier formats. |
| Resource exhaustion | Token-bucket rate limits per client address (an IPv4 address or IPv6 /64, taken from X-Forwarded-For only behind the configured number of trusted proxies) and per key; caps on sandboxes per address and on accounts and payments per sandbox; `/readyz` reuses its database ping for a second; sandbox expiry with a cleanup task; statement timeouts; server read, write, and idle timeouts; bounded actor mailboxes that answer 429 instead of queueing. |
| SSRF | The server makes no outbound requests to user-supplied URLs. Webhooks are deliberately not implemented. |
| XSS and script injection in the web app | React escapes rendered values; no inline scripts; a strict Content-Security-Policy (`script-src 'self' 'wasm-unsafe-eval'`), no third-party origins. |
| Clickjacking | `frame-ancestors 'none'`. |
| Cross-origin abuse of the API | CORS limited to the configured web origin. API keys are bearer tokens, not cookies, so CSRF does not apply. |
| Secrets in the repository | Secrets come only from environment variables; `.env.example` holds no real values; gitleaks runs in CI. Logs are structured and never contain keys or the pepper. |
| Supply chain | Lockfiles; exact version pins; GitHub Actions pinned by commit SHA with least-privilege permissions; govulncheck and npm audit in CI; Dependabot. |
| Container escape impact | Static binary on a distroless base, non-root user (UID 65532), no shell. The process writes nothing to disk, so it runs with `docker run --read-only` (docs/DEPLOY.md), but `deploy/render.yaml` sets no read-only root filesystem, so on Render it is writable. |

## Retention of actor state

Expiry removes a sandbox from the API's read model only. The actors prune
their own state only when `SWITCHYARD_RETENTION` sets a retention window
(ADR 0023, docs/PROTOCOL.md section 9); it is off by default. When it is
off, each bank keeps its accounts, ledger journal, per-transaction records,
and inbox entries for ever; the PSP and the switch keep one record per
payment and the PSP one per idempotency key. All of it is reloaded into
memory when the server starts (ADR 0004).

The bound is per client address, not in total. A sandbox is recorded
before its banks open any account, so a creation attempt that fails
afterwards still counts against the cap of 5 live sandboxes per address
(IPv4 address or IPv6 /64) for its 24 hours. One address can therefore add
at most 5 sandboxes per 24 hours, each with 6 accounts and at most 1,000
payments. Many addresses can add without limit.

Consequence without a window: memory use, database size, and start-up time
grow with everything the deployment has ever processed, until the free-tier
instance runs out of memory or the database out of storage. The remedy is
operational: reset the deployment with a new database (see
docs/DEPLOY.md).

With a window, the per-payment records of settled payments are deleted
after the window without messages, so memory and start-up time are bounded
by the payments of the last window. Accounts, balances, and the journal
still grow: the journal is the audit trail and is never pruned. Pruning
adds its own risks:

- A late message after the window is taken as new. The window must exceed
  every retry, poll, and restart; the server refuses a window under one
  hour. A network or operator that holds a message back for longer than the
  window (for example, a queue replayed after an outage) could make a bank
  reserve a pruned debit again. The ledger stays double-entry, and
  `switchyard-server audit` still verifies the journal, but the payer would
  hold money that no transaction releases until an operator voids it.
- An `Idempotency-Key` is honoured for the window only. A client that
  retries a payment after the window, with the same key, starts a second
  payment. Clients must not retry, or reuse a key, after the window.
- A clock step forward prunes early. The server measures the window on a
  monotonic clock (`runtime.SteadyTime`), so a wall-clock step does not
  move it; a restart resets it to the time of recovery, which only delays
  pruning.

## The API's read model

Balances, ledger entries, transitions, and outcomes served by the API are
a projection of the actors' storage, written asynchronously. A payment's
row is written in the same asynchronous write as its first observations,
after the PSP has accepted the payment, and the response waits for it
([ADR 0027](adr/0027-payment-row-rides-the-read-model-write.md)). Observations
queued when the process stops, and those of a commit whose outcome was
unknown, never reach it. Whenever an actor recovers, at start and after a
failed commit, the server replays what the read model lacks from the
bank's journal and the switch's state before the actor handles any input
([ADR 0021](adr/0021-repair-read-model-on-recovery.md)). Between such a
loss and the next recovery of the actor concerned, the read model can lag
the journal: a write the projector gives up on after its retry is repaired
only then. Replayed entries and transitions carry the time of the
recovery. The journal remains the record of truth, and
`switchyard-server audit` verifies it.

## Residual risks

- The per-sandbox payment cap is checked against a count the server
  keeps between reads of the stored rows. If the count is evicted from its
  cache while payments of the sandbox are in flight, those payments can
  take the sandbox past its cap by at most their number. Accepted: the cap
  bounds storage, and the overshoot is bounded by the per-key rate limit.
- A determined attacker with many addresses can exhaust the free-tier
  service. Rate limits bound the cost per address, not in total. Accepted
  for a demo.
- Free-tier cold starts let an attacker keep the service awake. Accepted.
- The in-process HMAC protects against bugs, not against an attacker who
  can execute code inside the server process.
- The sandbox exposes timing of payment processing, which is not sensitive.
- Truncating the idempotency key digest to 64 bits for the PSP admits
  collisions in principle. The API keeps no idempotency state (ADR 0019,
  migration `002_drop_idempotency.sql`), so only the PSP's record decides:
  two requests collide only if both their 64-bit keys and their 64-bit
  fingerprints match, about 2^-64 per pair of requests (see Double spend
  through retries above). Keys are keyed hashes, so a client cannot choose
  them to collide.
