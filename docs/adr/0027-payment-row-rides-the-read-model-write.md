# 0027 A payment's row rides the read model's write

Status: accepted; implemented in `internal/api` (`Projector.Store`,
`ChangePayment`, `executePayment`) and in `memrepo` and `pgrepo` `Apply`.

Context: POST /v1/payments wrote the payment's row with its own
`CreatePayment` statement, on a goroutine of its own, while the payment
ran, and then waited for the Projector to apply the payment's
observations before answering. Each request therefore cost the read
model two durable writes, its row and the Projector's batch that held its
transitions and balances, and the request waited for both. The Projector
already groups the observations of many concurrent payments into one
`Apply`.

Decision:

- The read model stores payment rows. `ChangePayment` is a `Change` that
  inserts a payment unless a payment with its ID exists, so the first row
  wins and a repeat stores nothing. `PaymentRepo.CreatePayment` is gone.
- `Projector.Store(p, done)` queues the row in the same queue as the
  observations, and sends the result of the write that held it on `done`.
  If the batch fails, the Projector applies each entry on its own, as for
  observations, so one failure costs only itself and `done` gets that
  entry's own result.
- The request queues its row right after the PSP accepts the payment,
  before it waits for the outcome. The read model's catch-up that every
  response already waits for (`Projection.Sync`) then covers the row, and
  the request checks `done`: an error answers 500, as a failed
  `CreatePayment` did. A repeat queues the row too, because the request
  that started the payment may have ended, or its process crashed, before
  its row was written; it reads its body from the read model after the
  catch-up, which holds the row.
- `Deps.Projection` is now required: there is no synchronous read-model
  writer to fall back to.
- The waits of the response run on the request's goroutine. The
  catch-up starts the Projector's write at once and the PSP's commit is
  already running, so waiting for one and then the other takes as long as
  the longer of the two; no goroutine is needed to overlap them.

Consequences:

- A payment costs one fewer statement and one fewer durable write per
  request, and the row shares the commit of the batch that holds the
  payment's first observations.
- The row and the payment's first transition land in one write, in that
  order, so a reader never sees a transition of a payment it cannot load.
- A row is written after the PSP accepted the payment, as before. A crash
  between the two leaves a payment without a row until a repeat of the
  request stores it; repair (ADR 0021) needs the row and still does
  nothing for such a payment, as before.
- The payment count that the per-sandbox cap reads includes a row once
  its batch is written, which is no later than the response, as before.
