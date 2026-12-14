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
	// notes explains how the bug surfaces, in docs/MUTATIONS.md and in the
	// JSON the web bug gallery reads.
	notes string
}

var catalogue = [mutation.Count + 1]mutationInfo{
	mutation.M01: {
		title:       "Bank skips inbox dedup",
		description: "The bank decides a duplicated request again instead of replaying its recorded reply.",
		expected:    []string{"I11"},
		notes: "Only the inbox replay is skipped. The per-transaction state table still refuses a " +
			"second reserve, commit, void, or credit and answers every duplicate with the reply the " +
			"inbox would replay, so no message or posting changes: this is an equivalent mutation, " +
			"kept and documented in ADR 0017. I11 (reply stability) checks the property the inbox " +
			"provides and does not fire. M12 is the combined bug that also bypasses the state table.",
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
			"write) shows the bug. The switch has already acted on the lost result: for example a " +
			"lost reserve leaves the later DebitCommit unanswered, and a lost credit, commit, or " +
			"void leaves ledgers that contradict the switch's outcome. Which invariant fires " +
			"first depends on the step that was lost.",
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
			"payment whose original request or answer was lost never moves on (I8). Every such " +
			"payment re-sends until the liveness bound and the bank records an inbox entry per " +
			"re-send.",
	},
	mutation.M09: {
		title: "Torn WAL record accepted",
		description: "Recovery in the simulator's write-ahead-log store accepts a torn record instead of " +
			"discarding it. This mutates the simulator's storage test double, not production storage.",
		expected: []string{"I1"},
		notes: "The accepted prefix of a torn batch holds only part of a step, for example a " +
			"posting's balance updates without the transaction record that explains them. Which " +
			"invariant fires first depends on which part survived.",
	},
	mutation.M10: {
		title:       "Timers not re-armed",
		description: "The switch does not re-arm timers after a restart, so a payment whose last message was lost never moves on.",
		expected:    []string{"I8"},
		notes: "Needs a switch restart with a non-terminal payment whose re-sent request or its " +
			"answer is then lost.",
	},
	mutation.M11: {
		title:       "Reversal reported as FAILED",
		description: "The switch records a reversed payment as FAILED instead of REVERSED.",
		expected:    []string{"I9"},
		notes: "Money is conserved and the PSP copies the switch, so only the outcome check " +
			"sees it: FAILED promises that nothing was ever reserved, but this payment's debit " +
			"was reserved and then voided.",
	},
	mutation.M12: {
		title: "Repeated reserve or credit decided as new",
		description: "The bank skips the inbox for DebitReserve and Credit and decides them from an " +
			"empty transaction record, so a duplicate is applied again.",
		expected: []string{"I2"},
		notes: "A DebitReserve or Credit bypasses both the inbox replay and the per-transaction " +
			"state check, so any second copy (a network duplicate or a switch retry whose " +
			"original was applied) posts again. This was M01 before M01 was reduced to the " +
			"inbox alone.",
	},
	mutation.M13: {
		title: "Write before recovery lands after it",
		description: "The simulator's write-ahead-log store lets a write whose Update reported a crash land " +
			"after the node has recovered, instead of fencing it. This mutates the simulator's storage " +
			"test double; production stores must implement the same fence.",
		expected: []string{"I1", "I2", "I3", "I5"},
		notes: "Needs a late write (the crash family's storage faults) that lands after the node's " +
			"restart. The rebuilt actor has already acted on state that the stale write then " +
			"overwrites: a request applied again because its first application had not landed " +
			"yet (I2), a credit applied after a void or a void after a credit (I3), a switch or " +
			"PSP state that moves back from a terminal state (I5), or account balances that no " +
			"longer match the postings (I1). Which invariant fires first depends on the write.",
	},
	mutation.M14: {
		title:       "Tenant ignored",
		description: "The bank accepts a DebitReserve or Credit whose tenant does not own the account.",
		expected:    []string{"I10"},
		notes: "The workload opens accounts for several tenants and issues payments that name a " +
			"tenant owning neither the payer nor the payee. With the check gone such a payment " +
			"completes, which the client's final audit reports.",
	},
	mutation.M15: {
		title:       "Conflicting opening accepted",
		description: "The bank answers OPENED to an OpenAccount for an existing account whatever its tenant and opening balance.",
		expected:    []string{"I10"},
		notes: "The workload sometimes repeats an OpenAccount with another tenant or opening balance. " +
			"The bank posts nothing for the repeat, so no money moves, but the client is told that " +
			"the account was opened on terms it was not opened on, which the client reports when " +
			"it sees OPENED for two sets of terms.",
	},
	mutation.M16: {
		title: "Terminal status pushed before durable commit",
		description: "The switch sends the PSP its terminal notification before the commit that makes the " +
			"terminal state durable, so a crash in that commit leaves the PSP with an outcome the switch " +
			"does not hold.",
		expected: []string{"I5"},
		notes: "Only the push path can show the bug: a poll answer is built from the durable state. " +
			"It needs a switch storage crash inside a terminal commit. The PSP then reports the " +
			"outcome to its client while the restarted switch is still in the previous state, " +
			"which I5 reports when the client reply is sent.",
	},
	mutation.M17: {
		title: "Group replies before its commit",
		description: "Group commit sends a group's messages before the write that makes the group durable, " +
			"so a crash in that write lets replies and requests escape for steps that never happened.",
		expected: []string{"I3", "I5"},
		notes: "The bug is in internal/groupcommit, which the runtime and the simulator share, so only " +
			"runs whose profile groups can show it (the swarm profile groups on about half of its " +
			"seeds; --group on forces it). It needs a storage crash inside a group's commit, after " +
			"which another node acts on a message whose cause was lost.",
	},
	mutation.M18: {
		title: "Settled records pruned too early",
		description: "Every actor prunes a settled record a tenth of the retention window after the last " +
			"message about it, before the retries, polls, client retries, and late copies the window " +
			"is sized for have stopped arriving.",
		expected: []string{"I6", "I5", "I2"},
		notes: "Only runs whose profile prunes can show it: the retention profile, and swarm seeds that " +
			"lose no messages, have no partitions, and whose clocks do not jump. A client retry or " +
			"duplicate that reaches the PSP after it forgot the key starts a second payment, which I6 " +
			"reports; a late request that reaches the switch or a bank re-creates the record, which I5 " +
			"or I2 reports.",
	},
	mutation.M19: {
		title: "Completion reported before it is decided",
		description: "The switch reports COMPLETED from CREDIT_UNCERTAIN, where a CANCELLED reply can still " +
			"reverse the payment, instead of from CREDIT_POSTED.",
		expected: []string{"I5"},
		notes: "It needs a credit deadline, so a delayed or lost credit or credit reply. The PSP reports " +
			"COMPLETED to its client while the switch is at CREDIT_UNCERTAIN, which I5 reports at once.",
	},
}

// writeChanges documents the workload and fault-profile changes made to
// detect the mutations.
func writeChanges(w *textWriter) {
	w.printf("## Workload and profile changes\n\n")
	w.printf("The workload and the fault profiles are those used by every search; the\n")
	w.printf("tight-timeouts family of the swarm profile already makes deadlines fire while\n")
	w.printf("messages are in flight (M03, M04, M05), and the crash family's storage faults\n")
	w.printf("crash inside commits often enough for M02, M06, and M10.\n\n")
	w.printf("One change to the tight-timeouts family: it scales the deadlines and the first\n")
	w.printf("retry and poll intervals but no longer the retry and poll caps. With scaled caps,\n")
	w.printf("payments that a mutation leaves stuck re-sent every few milliseconds until the\n")
	w.printf("liveness bound, and some M08 and M10 runs reached the simulator's event limit\n")
	w.printf("without a verdict (M08 seed 2: 5,000,001 events at 122 s; now 137,616 events and\n")
	w.printf("an I8 verdict at 140 s).\n\n")
}
