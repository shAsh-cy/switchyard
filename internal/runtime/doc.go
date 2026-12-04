// Package runtime runs the protocol actors of internal/core in a production
// process. It provides the environment the simulator provides in tests: a
// wall clock whose timers post into the actor's mailbox, a crypto/rand
// source, a transaction ID source that never reuses an ID across restarts,
// an in-process transport with per-link HMAC-SHA-256 authentication, and
// one goroutine per actor that processes its mailbox strictly serially.
//
// # Group commit
//
// An actor's loop takes up to Config.MaxDrain queued inputs (messages and
// fired timers) and hands them to the actor one at a time, exactly as the
// simulator does. The drain is one group of internal/groupcommit, the same
// code the simulator runs and searches (ADR 0018): during the drain the
// actor's Storage and Network are the group, every Storage.Update the actor
// makes is merged into one batch and returns nil at once, and every message
// the actor sends, every timer it arms, every event it observes, and every
// event it staged in a batch with Batch.Emit (ADR 0013) is buffered in step
// order. When the drain ends, the group writes the merged batch with a
// single Update on the real Storage (one PostgreSQL transaction). Only after
// that Update succeeds are the buffered effects released, in this order:
// observations, messages, timers. Only the mailbox and the wall-clock
// timers are specific to the runtime.
//
// This keeps the "effects after commit" rule of docs/PROTOCOL.md §7. Each
// step's state changes are durable before any of its effects leave the
// actor: the merged commit contains every step of the drain, so no released
// message or observation can describe a state that is not durable. Merging
// is invisible to the actors because they never read Storage on the hot path
// (ADR 0004): each step sees the in-memory state left by the previous one,
// and a later Put of a key in the merged batch overrides an earlier one, so
// the durable result equals applying the steps' batches one after another.
//
// If the merged Update fails, or any step returns an error, the buffered
// effects are dropped and the actor is discarded and rebuilt from Storage
// through its Factory and Recover. Seen from outside, this is a crash before
// the first step's commit: inputs consumed by the drain are lost, which the
// protocol already tolerates as message loss (senders retry) and timer loss
// (Recover re-arms timers). Recover itself runs as a drain, so the messages
// it re-sends are also released only after its own commit.
//
// Releasing observations before messages gives read models fed by the
// observer a causal guarantee: by the time any actor or client receives a
// message, the events that its sender committed with it have been recorded.
//
// # Backpressure
//
// Mailboxes are bounded. A message from one actor to another that finds the
// receiver's mailbox full is dropped, which the protocol treats as loss.
// Client requests are admitted only while the receiver's mailbox holds fewer
// than Config.AdmitLimit messages, so the API can answer 429 instead of
// queueing without limit, and protocol traffic keeps headroom. Fired timers
// are never dropped: they wait in a separate list bounded by the number of
// armed timers.
//
// # Scenario payees
//
// The sandbox scenarios are transport interceptors (Scenarios), never
// branches in protocol code: the hook changes what the network delivers,
// and the real actors react to it.
package runtime
