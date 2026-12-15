# Protocol

This document is normative. The Go code in `internal/core` implements it, and
the simulator checks it against the invariants in [INVARIANTS.md](INVARIANTS.md).
All money is fake. This is not a real UPI implementation, is not NPCI-compliant,
and is not affiliated with NPCI.

## 1. Actors

| Node | ID | Role |
|---|---|---|
| client | 0 | The workload in the simulator, the HTTP API in the server. Not a protocol actor. |
| psp | 1 | Payer PSP. Accepts client payments with an idempotency key, drives them through the switch, reports status. |
| switch | 2 | Owns the payment state machine. Talks to the remitter and the beneficiary bank. |
| bank1..bankN | 3.. | Banks. Any bank can be remitter, beneficiary, or both for one payment. |

The simulator runs 2 banks by default and the sandbox runs 3.

Every actor is a single-threaded state machine with three entry points:
`Recover`, `Handle(message)`, and `Fire(timer)` (`core.Actor`). The
environment calls them strictly serially.

## 2. Money and ledger

Money is `core.Paise` (`int64` minor units, INR only) with checked
arithmetic. A single payment is between 1 and `core.MaxPaymentAmount` paise.

Each bank keeps a double-entry ledger. Every posting moves an amount from one
account to another, so the sum of all balances in a bank never changes. The
accounts are:

| Account | Number | Meaning |
|---|---|---|
| funding | 1 | Source of opening balances. Its balance is minus the bank's initial total. |
| holds | 2 | Payer money reserved for in-flight payments. |
| settlement payable | 3 | Money this bank owes to beneficiary banks for committed debits. |
| settlement receivable | 4 | Credits paid out to payees, owed by remitter banks. Goes negative as credits are applied. |
| customer accounts | 16 and up | Payer and payee available balances. |

`core.AccountID` packs the bank NodeID into its top 8 bits, so every account
belongs to exactly one bank.

Postings per step:

| Step | Bank | From | To |
|---|---|---|---|
| opening | every bank, at genesis | funding | customer |
| reserve | remitter | payer | holds |
| commit | remitter | holds | settlement payable |
| void | remitter | holds | payer |
| credit | beneficiary | settlement receivable | payee |

Settlement between banks is outside this protocol. At quiescence the sum of
all payables equals minus the sum of all receivables (I7).

Every posting is also appended to the bank's journal, an append-only record
hash-chained with SHA-256 per bank (`switchyard-server audit` verifies it).

## 3. Messages

Every request is idempotent by `(sender, msg_id)`. `msg_id` is derived from
`(txn_id, step)` by `core.MsgIDFor`, so a retry is the same message. A reply
carries the `msg_id` of its request.

| Direction | Request | Step | Reply kind | Results |
|---|---|---|---|---|
| client to PSP | `ClientPay` | | `ClientReply` | status, or `REJECTED` on key reuse with a different body |
| client to PSP | `ClientStatus` | | `ClientReply` | status |
| PSP to switch | `Pay` | 1 | `StatusReply` | current status: terminal, or `PENDING` |
| PSP to switch | `Status` | 7 | `StatusReply` | current status, `UNKNOWN` if never seen |
| switch to PSP | (none) | 8 | `StatusReply` | decided terminal status, unsolicited (see below) |
| switch to remitter | `DebitReserve` | 2 | `ReserveReply` | `RESERVED`, `DECLINED` |
| switch to beneficiary | `Credit` | 3 | `CreditReply` | `CREDITED`, `DECLINED` |
| switch to remitter | `DebitCommit` | 4 | `CommitReply` | `COMMITTED` |
| switch to remitter | `DebitVoid` | 5 | `VoidReply` | `VOIDED` |
| switch to beneficiary | `CreditCancel` | 6 | `CancelReply` | `CANCELLED`, `ALREADY_CREDITED` |

| client to bank | `OpenAccount` | | `OpenReply` | `OPENED`, `DECLINED` with `INVALID` or `IDEM_MISMATCH` (posts the opening balance from funding) |

Client messages use the client's request id as `msg_id`; they are not part of
the inter-actor protocol and carry `Key` (idempotency key) and `Fingerprint`.

### Terminal notification

When the switch's status for a transaction becomes terminal (§4: on entering
`CREDIT_POSTED`, `FAILED`, or `REVERSED`), the switch sends the PSP a
`StatusReply` carrying that status and `msg_id`
`MsgIDFor(txn, StepNotify)`, after the commit that makes the state durable
(ADR 0016, ADR 0024). The move from `CREDIT_POSTED` to `COMPLETED` reports
the same status and sends nothing, and neither does a `Pay` that goes
straight to `FAILED` (§4): the reply to the `Pay` carries the status. The notification answers no request and
nothing answers it. It has no
outbox entry, is sent once, is never re-sent, and is not recovered after a
restart. It is a hint that saves the PSP a poll interval: the PSP's
`Status` polling (§6) still guarantees that the PSP learns the outcome.

### Message schema

`core.Message` is one flat struct for every kind. Fields a kind does not use
are zero.

| Field | Type | Used by |
|---|---|---|
| `ID` | `MsgID` | all |
| `Txn` | `TxnID` | all except `ClientPay`, `ClientStatus` |
| `Kind` | `MsgKind` | all |
| `From`, `To` | `NodeID` | all |
| `Amount` | `Paise` | `ClientPay`, `Pay`, `DebitReserve`, `Credit`, and their replies |
| `Payer`, `Payee` | `AccountID` | `ClientPay`, `Pay`, `DebitReserve`, `Credit` |
| `Key`, `Fingerprint` | `IdemKey`, `Fingerprint` | `ClientPay`, `ClientStatus`, `ClientReply`; also copied into `Pay` so that the runtime's audit trail and scenario hooks can correlate a transaction with its client request. The switch ignores them. |
| `Tenant` | `TenantID` | `ClientPay`, `Pay`, `DebitReserve`, `Credit`, `OpenAccount`; 0 in the simulator |
| `Result` | `Result` | bank replies |
| `Reason` | `Reason` | `DECLINED` and `REJECTED` replies; informational only |
| `Status` | `PaymentStatus` | `StatusReply`, `ClientReply` |
| `Tag` | 32 bytes | HMAC-SHA-256 over the encoded body for the link `From -> To` |

The binary encoding is fixed-size and specified in
[TRACE_FORMAT.md](TRACE_FORMAT.md#message-encoding).

## 4. Switch state machine

```text
INITIATED         --RESERVED-->                          DEBIT_RESERVED
INITIATED         --DECLINED-->                          FAILED
INITIATED         --reserve deadline-->                  REVERSAL_PENDING
DEBIT_RESERVED    --CREDITED-->                          CREDIT_POSTED
DEBIT_RESERVED    --DECLINED-->                          REVERSAL_PENDING
DEBIT_RESERVED    --credit deadline-->                   CREDIT_UNCERTAIN
CREDIT_UNCERTAIN  --ALREADY_CREDITED or late CREDITED--> CREDIT_POSTED
CREDIT_UNCERTAIN  --CANCELLED or late DECLINED-->        REVERSAL_PENDING
CREDIT_POSTED     --COMMITTED-->                         COMPLETED
REVERSAL_PENDING  --VOIDED-->                            REVERSED
```

Terminal states: `COMPLETED`, `FAILED`, `REVERSED`. A terminal state has
no outbox entry and is never left.

The status the switch reports (`StatusReply` to `Pay`, `Status`, and the
notification) is decided one state earlier for a completed payment:

| State | Reported status |
|---|---|
| INITIATED, DEBIT_RESERVED, CREDIT_UNCERTAIN, REVERSAL_PENDING | `PENDING` |
| CREDIT_POSTED, COMPLETED | `COMPLETED` |
| FAILED | `FAILED` |
| REVERSED | `REVERSED` |

`CREDIT_POSTED` has one exit, `COMPLETED` on `COMMITTED`: the credit is
applied, and the payer bank holds the debit as a reservation that only
`DebitVoid` releases, which the switch sends only from `REVERSAL_PENDING`, a
state `CREDIT_POSTED` never reaches. The bank cannot refuse the commit of a
reserved debit (§5). So the outcome is decided when `CREDIT_POSTED` is
durable, and `DebitCommit` that follows moves the held money to settlement
without changing it (ADR 0024). `CREDIT_UNCERTAIN` is not decided: a
`CANCELLED` reply still reverses the payment.

Every transition whose reported status becomes terminal, except a `Pay`
that goes straight to `FAILED`, is followed, after its commit, by the
terminal notification to the PSP (§3). A switch record at
`CREDIT_POSTED` is decided but not terminal: it keeps its outbox entry
(`DebitCommit`) and its retry timer, and it is not pruned (§9) until it
reaches `COMPLETED`.

### State table

Each row is a state; each column an input. A cell gives the next state and the
outbound request written to the outbox in the same commit. A dash means the
input is ignored (an `Ignored` event is observed and nothing is written).

| State | `Pay` (new) | `RESERVED` | `DECLINED` (reserve) | `CREDITED` | `DECLINED` (credit) | `ALREADY_CREDITED` | `CANCELLED` | `COMMITTED` | `VOIDED` | reserve deadline | credit deadline |
|---|---|---|---|---|---|---|---|---|---|---|---|
| (none) | INITIATED, send `DebitReserve`, arm reserve deadline | - | - | - | - | - | - | - | - | - | - |
| INITIATED | reply status | DEBIT_RESERVED, send `Credit`, arm credit deadline | FAILED | - | - | - | - | - | - | REVERSAL_PENDING, send `DebitVoid` | - |
| DEBIT_RESERVED | reply status | - | - | CREDIT_POSTED, send `DebitCommit` | REVERSAL_PENDING, send `DebitVoid` | - | - | - | - | - | CREDIT_UNCERTAIN, send `CreditCancel` |
| CREDIT_UNCERTAIN | reply status | - | - | CREDIT_POSTED, send `DebitCommit` | REVERSAL_PENDING, send `DebitVoid` | CREDIT_POSTED, send `DebitCommit` | REVERSAL_PENDING, send `DebitVoid` | - | - | - | - |
| CREDIT_POSTED | reply status | - | - | - | - | - | - | COMPLETED | - | - | - |
| REVERSAL_PENDING | reply status | - | - | - | - | - | - | - | REVERSED | - | - |
| COMPLETED, FAILED, REVERSED | reply status | - | - | - | - | - | - | - | - | - | - |

A `Pay` for a transaction the switch has never seen whose payer or payee bank
does not exist, or whose amount is out of range, goes straight to `FAILED`
without contacting any bank. The commit records the transaction and has
no outbox entry to delete, and the reply to the `Pay` reports `FAILED`. `Status` never changes state; it replies with the
current status (`UNKNOWN` if the transaction is unknown).

### Fencing

The switch accepts a result only in the state that is waiting for it. A
result for a superseded step is ignored. The two exceptions are the late
`CREDITED` and late `DECLINED` credit results in `CREDIT_UNCERTAIN`: once a
beneficiary bank has answered a credit, that answer is a stable fact (the bank
will never answer the same credit differently), so the switch may act on it.

A result is matched to its step through its `msg_id`: a `ReserveReply` must
carry `MsgIDFor(txn, StepReserve)`, and so on. A reply with any other `msg_id`
is ignored.

## 5. Bank state machines

A bank keeps two independent per-transaction states: a debit side (as
remitter) and a credit side (as beneficiary). For an intra-bank payment both
sides exist in the same bank.

### Debit side

| State | `DebitReserve` | `DebitCommit` | `DebitVoid` |
|---|---|---|---|
| (none) | funds available: post reserve, RESERVED, reply `RESERVED`; otherwise DECLINED, reply `DECLINED` | ignore | DEBIT_TOMBSTONE, reply `VOIDED` |
| DEBIT_RESERVED | reply `RESERVED` | post commit, DEBIT_COMMITTED, reply `COMMITTED` | post void, DEBIT_VOIDED, reply `VOIDED` |
| DEBIT_DECLINED | reply `DECLINED` | ignore | reply `VOIDED` |
| DEBIT_COMMITTED | reply `RESERVED` | reply `COMMITTED` | ignore |
| DEBIT_VOIDED | reply `RESERVED` | ignore | reply `VOIDED` |
| DEBIT_TOMBSTONE | reply `DECLINED` (reason `TOMBSTONED`) | ignore | reply `VOIDED` |

"ignore" cells cannot be reached by a correct switch. The bank observes an
`Ignored` event and does not reply, so a buggy switch stalls (caught by I8)
instead of corrupting the ledger.

### Credit side

| State | `Credit` | `CreditCancel` |
|---|---|---|
| (none) | payee exists: post credit, CREDIT_APPLIED, reply `CREDITED`; otherwise CREDIT_DECLINED, reply `DECLINED` | CREDIT_CANCELLED (tombstone), reply `CANCELLED` |
| CREDIT_APPLIED | reply `CREDITED` | reply `ALREADY_CREDITED` |
| CREDIT_DECLINED | reply `DECLINED` | reply `CANCELLED` |
| CREDIT_CANCELLED | reply `DECLINED` (reason `TOMBSTONED`) | reply `CANCELLED` |

### Tenants

Every account records the tenant it was opened for (0 for genesis accounts).
A `DebitReserve` whose `Tenant` differs from the payer's tenant, or a
`Credit` whose `Tenant` differs from the payee's, is `DECLINED` with reason
`UNKNOWN_ACCOUNT`. The API checks ownership first; the bank re-checks so that
a bug in the API cannot move money across sandboxes.

### Opening accounts

`OpenAccount` from the client carries the new account id in `Payer`, the
opening balance in `Amount`, and the tenant. The bank answers:

- `DECLINED` with `INVALID` if the account is not a customer account of this
  bank, the opening balance is negative, or the funding account cannot
  cover it.
- If the account does not exist, `OPENED`: the bank posts the opening
  balance from its funding account and records the tenant and the opening
  balance with the account.
- If it exists with the same tenant and opening balance, `OPENED` without
  posting: the request is a repeat.
- If it exists with another tenant or opening balance, `DECLINED` with
  `IDEM_MISMATCH`, without posting. An account written before opening
  balances were recorded compares the tenant only.

The simulator's workload and the sandbox both open accounts. The first
opening posting of each account counts in the initial total for I1 and I7.

### Inbox

Before consulting the state table, a bank looks up `(sender, msg_id)` in its
inbox. If the request was already applied, the bank replays the recorded
reply. Otherwise it applies the state table and records the reply in the
inbox in the same commit as the state change and postings. The inbox and the
state table each prevent double application on their own, and each answers a
duplicate with the reply it first got: the state table records the result,
reason, and amount it decided, so every repeat cell reproduces the original
reply (I11, ADR 0017).

## 6. PSP

The PSP keeps one record per client idempotency key: the request fingerprint,
the payment details, the `TxnID` it allocated, and the PSP state.

| State | `ClientPay` same key, same fingerprint | `ClientPay` same key, other fingerprint | `StatusReply` PENDING | `StatusReply` terminal, answer or notification | `StatusReply` UNKNOWN | notification, not terminal | client deadline | retry / poll timer |
|---|---|---|---|---|---|---|---|---|
| (none) | allocate TxnID, PSP_SUBMITTED, send `Pay`, arm client deadline and retry | n/a | - | - | - | - | - | - |
| PSP_SUBMITTED | reply `PENDING` | reply `REJECTED` | mark acknowledged, poll `Status` | PSP_COMPLETED/FAILED/REVERSED, reply terminal status | resend `Pay` | - | PSP_PENDING, reply `PENDING` | resend `Pay` if unacknowledged, else send `Status` |
| PSP_PENDING | reply `PENDING` | reply `REJECTED` | keep polling | terminal state, reply terminal status | resend `Pay` | - | - | as above |
| terminal | reply the terminal status | reply `REJECTED` | - | - | - | - | - | - |

The `StatusReply` columns other than the notification ones apply to a reply
whose `msg_id` is that of the PSP's `Pay` or `Status`. A terminal
notification (`msg_id` `MsgIDFor(txn, StepNotify)`) is accepted like a
terminal answer, whether or not the PSP has a poll outstanding and whether
or not its `Pay` was acknowledged: a terminal status never changes (I5), so
a copy that is duplicated, delayed, or reordered behind a poll answer says
the same as that answer. A `StatusReply` for a transaction the PSP does not
own, with any other `msg_id`, or in a terminal state is ignored.

The PSP never reports a terminal status it has not received from the switch.
A `REJECTED` reply creates no transaction.

### The HTTP API

In the server, the client is the HTTP API, and this record is its only
idempotency layer (ADR 0019): the API keeps no idempotency state of its
own. `POST /v1/payments` maps the API key and the `Idempotency-Key` header
to the 64-bit key with an HMAC under the server's secret, takes the
fingerprint from the canonical request body, and sends `ClientPay` for
every request, repeats included. The PSP's answer decides the response:

- A `Pay` for the request's fingerprint means the PSP started the payment:
  the API answers with it as a new payment.
- A reply with a `TxnID` means the key already had a record with this
  fingerprint: the API answers with that payment and
  `Idempotent-Replayed: true`. Its status may have moved from `PENDING` to
  a terminal status since an earlier answer; a terminal status never
  changes.
- `REJECTED` (`IDEMPOTENCY_MISMATCH`) is 422 `idempotency_key_mismatch`.

The API takes a payment's status from the switch's first transition that
reports a terminal status (`runtime.Trail.Settled`, and the read model's
projector and repair), so a `POST` answers `COMPLETED` once `CREDIT_POSTED`
is durable and the PSP holds the status. A replay, a `GET`, and the read
model report the same status from then on. Only the payment's
`transitions` may grow: the `COMPLETED` transition, and the payer's
`commit` ledger entry that moves its held amount, follow the response.

Requests with one key may run at the same time; the PSP handles their
`ClientPay` one after another, so they all wait on the same transaction.
A request only acts on messages that carry its own fingerprint, so a
concurrent request with another body neither answers with the payment nor
makes it fail. A request lost after the API accepted it, before or after
the PSP committed it, leaves at most the PSP's record; a retry with the
same key finds it or starts the payment, never a second one. The sandbox's
payment cap is checked only for a key the PSP does not know
(`ClientStatus` answers `UNKNOWN`), so a repeat is answered at the cap.

## 7. Rules that make it safe

- **Tombstones.** `DebitVoid` for an unseen transaction records a tombstone,
  so a late `DebitReserve` is refused. `CreditCancel` for an unseen
  transaction records a tombstone, so a late `Credit` is refused. Once a
  credit is applied, `CreditCancel` returns `ALREADY_CREDITED` and the switch
  must commit the debit.
- **Fencing.** See §4.
- **Transactional outbox.** The switch writes each state transition and its
  outbound request in one atomic `Storage.Update`. Each non-terminal
  transaction has exactly one outstanding request. Unanswered requests are
  re-sent with exponential backoff and full jitter: commit, void, and cancel
  until answered; reserve and credit until their deadline moves the state on.
- **Inbox dedup.** See §5.
- **Effects after commit.** An actor step reads state, decides, commits state
  plus outbox atomically, and only then sends messages. This includes the
  terminal notification to the PSP. A crash before the
  commit leaves no effect. A crash after the commit is repaired by `Recover`,
  which re-sends every outbox entry. When several steps of one actor are
  committed together (group commit, ADR 0018), no effect of any of them
  leaves before the group's single commit, and a crash in it drops them all.
- **Timers are re-armed on restart** and are never trusted for safety. A
  deadline only ever moves a transaction onto a path that tombstones protect.
- **PSP idempotency.** See §6.
- **Terminal statuses are stable facts.** The PSP may act on a terminal
  status from any `StatusReply` of the switch for its transaction, asked
  for or not, because the switch reports a terminal status only once the
  outcome is decided, and never moves to a state that reports another
  status (§4).
- **Retention bounds the tombstones' lifetime.** With a retention window
  (`Retention`, §8), each actor deletes a settled record once no message
  about it has arrived for the window (§9). Every rule above that relies on
  a record existing then holds only for messages that arrive within the
  window of the previous one.

## 8. Timeouts

All timeouts are local-clock durations in `core.Config`. They affect liveness
only, except `Retention`.

| Name | Default | Meaning |
|---|---|---|
| `ReserveDeadline` | 2 s | INITIATED to REVERSAL_PENDING if no reserve result |
| `CreditDeadline` | 2 s | DEBIT_RESERVED to CREDIT_UNCERTAIN if no credit result |
| `RetryBase` | 50 ms | first re-send interval for an unanswered switch request |
| `RetryCap` | 1 s | maximum re-send interval |
| `ClientDeadline` | 3 s | PSP reports PENDING to the client after this |
| `PollBase` | 100 ms | first PSP re-send or `Status` poll interval |
| `PollCap` | 2 s | maximum PSP poll interval |
| `Retention` | 0 (off) | prune a settled record after this long without a message about it (§9). Unlike the others it bounds safety, not liveness |

Retry interval for attempt `n` (from 0): a uniformly random duration in
`[0, min(cap, base * 2^n)]` drawn from the actor's `Rand` (full jitter), with a
floor of `base / 2` so that retries never spin.

An actor keeps at most one pending retry timer per transaction. Timers are not
cancellable; an actor ignores a timer that no longer applies.

## 9. Retention

With `Retention` set to a window `W`, actors prune settled records
(ADR 0023). A record is settled when its state can no longer change:

| Actor | Settled record | Deleted with it | Message that counts as activity |
|---|---|---|---|
| Bank | transaction record whose debit side is not `DEBIT_RESERVED` | its inbox records (`MsgIDFor(txn, step)`, steps 2 to 6) | any switch request for the transaction |
| Switch | terminal transaction record (no outbox entry is left) | | any message with the TxnID |
| PSP | terminal idempotency record | | `ClientPay` or `ClientStatus` with the key, `StatusReply` for the TxnID |

Accounts, balances, and the ledger journal are never pruned.

Each actor notes on its own clock when a message about a settled record last
arrived (in memory; a restart counts as one) and arms one `Prune` timer
(TxnID 0) while it holds settled records. When the timer fires, the actor
deletes every record idle for `W` in one commit that stages a `Prune` event
per record, forgets them, and calls `Storage.Prune` to give the space back.

After a prune the actor treats the payment as unknown: the bank applies a
request for it as new, the switch answers `Pay` or `Status` with `UNKNOWN`
or starts it again, and the PSP answers `ClientStatus` with `UNKNOWN` and
starts a new payment for a `ClientPay` with the key. This is safe only if no
message about the payment arrives more than `W` after the previous one:
`W` must exceed the longest silence of a sender that still awaits an answer
(retry cap, poll cap, the client's retry interval, each plus a restart) plus
the longest time a message spends in flight, the clocks must not jump, and a
client must not reuse a key after `W`.

## 10. Sequence diagrams

### Happy path

```mermaid
sequenceDiagram
    participant C as client
    participant P as PSP
    participant S as switch
    participant R as remitter
    participant B as beneficiary
    C->>P: ClientPay(key, fp)
    P->>S: Pay
    S-->>P: StatusReply(PENDING)
    S->>R: DebitReserve
    R-->>S: RESERVED
    S->>B: Credit
    B-->>S: CREDITED
    Note over S: commit CREDIT_POSTED
    S-->>P: StatusReply(COMPLETED), unsolicited
    P-->>C: ClientReply(COMPLETED)
    S->>R: DebitCommit
    R-->>S: COMMITTED
    Note over S: commit COMPLETED
```

The client hears `COMPLETED` after seven sequential durable commits:
`PSP_SUBMITTED`, `INITIATED`, the reservation, `DEBIT_RESERVED`, the
credit, `CREDIT_POSTED`, and `PSP_COMPLETED`. The debit's commit and
`COMPLETED` run alongside the reply (ADR 0024).

If the notification is lost, the PSP's next `Status` poll gets the same
answer:

```mermaid
sequenceDiagram
    participant C as client
    participant P as PSP
    participant S as switch
    Note over S: commit CREDIT_POSTED
    S--xP: StatusReply(COMPLETED), unsolicited (lost)
    P->>S: Status
    S-->>P: StatusReply(COMPLETED)
    P-->>C: ClientReply(COMPLETED)
```

### Insufficient funds

```mermaid
sequenceDiagram
    participant P as PSP
    participant S as switch
    participant R as remitter
    P->>S: Pay
    S->>R: DebitReserve
    R-->>S: DECLINED (INSUFFICIENT_FUNDS)
    Note over S: FAILED
    S-->>P: StatusReply(FAILED), unsolicited
```

### Beneficiary declines

```mermaid
sequenceDiagram
    participant S as switch
    participant R as remitter
    participant B as beneficiary
    S->>R: DebitReserve
    R-->>S: RESERVED
    S->>B: Credit
    B-->>S: DECLINED (UNKNOWN_ACCOUNT)
    Note over S: REVERSAL_PENDING
    S->>R: DebitVoid
    R-->>S: VOIDED
    Note over S: REVERSED
```

### Reserve deadline, reserve lost or late

```mermaid
sequenceDiagram
    participant S as switch
    participant R as remitter
    S-xR: DebitReserve (lost, retried, all lost)
    Note over S: reserve deadline: REVERSAL_PENDING
    S->>R: DebitVoid
    Note over R: unseen: DEBIT_TOMBSTONE
    R-->>S: VOIDED
    Note over S: REVERSED
    S->>R: DebitReserve (late retry copy)
    R-->>S: DECLINED (TOMBSTONED), ignored by switch
```

### Credit deadline, credit never arrived

```mermaid
sequenceDiagram
    participant S as switch
    participant R as remitter
    participant B as beneficiary
    S->>R: DebitReserve
    R-->>S: RESERVED
    S-xB: Credit (lost)
    Note over S: credit deadline: CREDIT_UNCERTAIN
    S->>B: CreditCancel
    Note over B: unseen: CREDIT_CANCELLED tombstone
    B-->>S: CANCELLED
    Note over S: REVERSAL_PENDING
    S->>R: DebitVoid
    R-->>S: VOIDED
    Note over S: REVERSED
```

### Credit deadline, credit applied but its result lost

```mermaid
sequenceDiagram
    participant S as switch
    participant R as remitter
    participant B as beneficiary
    S->>B: Credit
    Note over B: CREDIT_APPLIED
    B--xS: CREDITED (lost)
    Note over S: credit deadline: CREDIT_UNCERTAIN
    S->>B: CreditCancel
    B-->>S: ALREADY_CREDITED
    Note over S: CREDIT_POSTED, reports COMPLETED
    S->>R: DebitCommit
    R-->>S: COMMITTED
    Note over S: COMPLETED
```

### PSP deadline, then status polling

```mermaid
sequenceDiagram
    participant C as client
    participant P as PSP
    participant S as switch
    C->>P: ClientPay
    P->>S: Pay
    S-->>P: StatusReply(PENDING)
    Note over P: client deadline
    P-->>C: ClientReply(PENDING)
    loop backoff
        P->>S: Status
        S-->>P: StatusReply(PENDING)
    end
    Note over S: REVERSED
    S-->>P: StatusReply(REVERSED), unsolicited
    P-->>C: ClientReply(REVERSED)
```

### Switch crash after commit, before send

```mermaid
sequenceDiagram
    participant S as switch
    participant R as remitter
    Note over S: commit INITIATED + outbox(DebitReserve)
    Note over S: crash before send
    Note over S: restart: Recover re-sends outbox, re-arms deadline
    S->>R: DebitReserve
    R-->>S: RESERVED
```

### Idempotency key reuse

```mermaid
sequenceDiagram
    participant C as client
    participant P as PSP
    C->>P: ClientPay(key K, fingerprint F1)
    C->>P: ClientPay(key K, fingerprint F1)
    P-->>C: ClientReply(original status)
    C->>P: ClientPay(key K, fingerprint F2)
    P-->>C: ClientReply(REJECTED, IDEMPOTENCY_MISMATCH)
```
