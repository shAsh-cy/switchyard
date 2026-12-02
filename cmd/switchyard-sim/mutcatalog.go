package main

import "github.com/shAsh-cy/switchyard/internal/core/mutation"

// mutationInfo is the fixed text about one mutation. The measured numbers
// are never part of it.
type mutationInfo struct {
	title       string
	description string
	// expected lists the invariants the protocol author expects to catch
	// the bug.
	expected []string
	// notes explains, in docs/MUTATIONS.md only, how the bug surfaces.
	notes string
}

var catalogue = [mutation.Count + 1]mutationInfo{
	mutation.M01: {
		title:       "Bank skips inbox dedup",
		description: "A duplicated DebitReserve or Credit is applied again.",
		expected:    []string{"I2"},
		notes: "A DebitReserve or Credit bypasses both the inbox replay and the per-transaction " +
			"state check, so any second copy (a network duplicate or a switch retry whose " +
			"original was applied) posts again.",
	},
	mutation.M02: {
		title: "State and outbox in separate commits",
		description: "The switch writes the state transition and the outbox entry in two commits, " +
			"so a crash between them strands the payment.",
		expected: []string{"I8"},
		notes: "Only a storage crash between the two commits shows the bug: the new state is " +
			"durable but the outbox still holds the previous request. States with a deadline " +
			"recover when the deadline fires; CREDIT_POSTED and REVERSAL_PENDING have none and " +
			"stay stuck.",
	},
	mutation.M03: {
		title: "Void without tombstone",
		description: "The bank answers DebitVoid for an unseen transaction without recording a tombstone, " +
			"so a late DebitReserve holds money forever.",
		expected: []string{"I7"},
		notes: "Needs a reserve deadline that fires while the DebitReserve is still in flight, " +
			"and the void to overtake it.",
	},
	mutation.M04: {
		title:       "Late RESERVED accepted",
		description: "The switch accepts a RESERVED result after the reserve deadline moved it to REVERSAL_PENDING.",
		expected:    []string{"I3"},
		notes: "Needs a reserve deadline that fires while the RESERVED result is in flight. The " +
			"void already sent then reaches the bank and the resumed payment is also credited.",
	},
	mutation.M05: {
		title: "Cancel without tombstone",
		description: "The bank answers CreditCancel for an unseen transaction without recording a tombstone, " +
			"so a late Credit is applied after the debit is voided.",
		expected: []string{"I3"},
		notes: "Needs a credit deadline that fires while the Credit is in flight, and the cancel " +
			"to overtake it.",
	},
	mutation.M06: {
		title: "Result before durable commit",
		description: "The bank emits its result before the commit is durable, so a crash loses an effect " +
			"the switch already acted on.",
		expected: []string{"I8", "I9"},
		notes: "Only a bank storage crash that loses the commit (a crash before the write or a torn " +
			"write) shows the bug. A lost reserve leaves the later DebitCommit unanswered (I8); a " +
			"lost credit, commit, or void leaves money that the ledgers cannot account for, which " +
			"the conservation check I7 reports before I9 runs.",
	},
	mutation.M07: {
		title:       "Fingerprint ignored",
		description: "The PSP matches idempotency keys without checking the request fingerprint.",
		expected:    []string{"I6"},
		notes:       "The workload reuses keys with a different amount, which the PSP must reject.",
	},
	mutation.M08: {
		title:       "Fresh msg_id per retry",
		description: "The switch derives a new msg_id on every retry, so bank dedup cannot recognise the retry.",
		expected:    []string{"I2"},
		notes: "The bank's per-transaction state table refuses a second reserve, commit, void, or " +
			"credit on its own, so the retried request is not applied twice and I2 cannot fire. " +
			"The bank answers the retry with its new msg_id, which the switch fences, so a " +
			"payment whose original request or answer was lost never moves on (I8).",
	},
	mutation.M09: {
		title:       "Torn WAL record accepted",
		description: "Recovery accepts a torn write-ahead-log record instead of discarding it.",
		expected:    []string{"I1"},
		notes: "The accepted prefix of a batch can hold a posting's balance update without the " +
			"rest of the step, so the checkers' mirror of the ledger and the bank's own " +
			"balances disagree.",
	},
	mutation.M10: {
		title:       "Timers not re-armed",
		description: "The switch does not re-arm timers after a restart, so a payment whose last message was lost never moves on.",
		expected:    []string{"I8"},
		notes: "Needs a switch restart with a non-terminal payment whose re-sent request or its " +
			"answer is then lost.",
	},
}

// writeChanges documents the workload and fault-profile changes made to
// detect the mutations.
func writeChanges(w *textWriter) {
	w.printf("## Workload and profile changes\n\n")
	w.printf("None. The workload and the fault profiles are those used by every search.\n\n")
}
