package main

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// storyEventBudget is the most events a focused story may take.
const storyEventBudget = 300

// TestStoriesFile replays every story of testdata/seeds/stories.txt and
// requires its detector to find the story's path on the recorded trace, in
// the named transaction, within the event budget. Every story has a line.
func TestStoriesFile(t *testing.T) {
	entries, err := world.ReadCorpus("../../testdata/seeds")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, e := range entries {
		if e.Story == "" {
			continue
		}
		seen[e.Story] = true
		t.Run(e.Story, func(t *testing.T) {
			st, ok := storyByName(e.Story)
			if !ok {
				t.Fatalf("%s: unknown story %q", e.Where, e.Story)
			}
			if st.mutation != e.Mutation {
				t.Fatalf("%s: mutation %q, the story needs %q", e.Where, e.Mutation, st.mutation)
			}
			if e.Mutation != "" && !mutation.Enabled {
				t.Skip("needs -tags mutation")
			}
			o, err := e.Options()
			if err != nil {
				t.Fatal(err)
			}
			o.Mode = sim.ModeRecord
			out, err := world.Run(o)
			if err != nil {
				t.Fatal(err)
			}
			events, err := decodeAll(out.Trace)
			if err != nil {
				t.Fatal(err)
			}
			txn, ok := st.detect(newTraceFacts(events))
			if !ok || txn != e.Txn {
				t.Fatalf("%s: detector found txn %d (%v), the line names txn %d", e.Where, txn, ok, e.Txn)
			}
			if out.Result.Events > storyEventBudget {
				t.Fatalf("%s: %d events, budget %d", e.Where, out.Result.Events, storyEventBudget)
			}
		})
	}
	for _, st := range stories {
		if !seen[st.name] {
			t.Errorf("no line in stories.txt for story %s", st.name)
		}
	}
}

// TestDetectRecoveredSendNeedsTheResend: the same crash without the
// re-send after the restart is not the recovery story.
func TestDetectRecoveredSendNeedsTheResend(t *testing.T) {
	ev := []core.Event{
		{Seq: 1, Kind: core.EvDeliver, Node: core.NodeSwitch, Txn: 1, Msg: core.MsgCreditReply},
		{Seq: 2, Cause: 1, Kind: core.EvTransition, Node: core.NodeSwitch, Txn: 1,
			StateFrom: core.SwitchDebitReserved.Code(), StateTo: core.SwitchCreditPosted.Code()},
		{Seq: 3, Cause: 1, Kind: core.EvCrash, Node: core.NodeSwitch, Flags: core.FlagMidStep},
		{Seq: 4, Cause: 3, Kind: core.EvRestart, Node: core.NodeSwitch},
		{Seq: 5, Cause: 4, Kind: core.EvSend, Node: core.NodeSwitch, Peer: core.BankNode(0), Txn: 1, Msg: core.MsgDebitCommit},
		{Seq: 6, Kind: core.EvTransition, Node: core.NodePSP, Txn: 1, StateTo: core.PSPCompleted.Code()},
		// The payment moves money between two banks, as every story's does.
		{Seq: 7, Kind: core.EvSend, Node: core.NodeSwitch, Peer: core.BankNode(0), Txn: 1, Msg: core.MsgDebitReserve},
		{Seq: 8, Kind: core.EvSend, Node: core.NodeSwitch, Peer: core.BankNode(1), Txn: 1, Msg: core.MsgCredit},
	}
	if txn, ok := detectRecoveredSend(newTraceFacts(ev)); !ok || txn != 1 {
		t.Fatalf("detector missed the recovery: %d %v", txn, ok)
	}
	ev[4].Cause = 1 // the send is not part of the recovery
	if _, ok := detectRecoveredSend(newTraceFacts(ev)); ok {
		t.Fatal("detector matched without a re-send from recovery")
	}
	ev[4].Cause = 4
	ev[7].Peer = core.BankNode(0) // the Credit goes to the payer's bank
	if _, ok := detectRecoveredSend(newTraceFacts(ev)); ok {
		t.Fatal("detector matched a payment within one bank")
	}
	ev[7].Peer = core.BankNode(1)
	ev[2].Flags |= core.FlagTorn
	if _, ok := detectRecoveredSend(newTraceFacts(ev)); ok {
		t.Fatal("detector matched a torn write, which loses the commit")
	}
}

// storyByName returns the story called name.
func storyByName(name string) (*story, bool) {
	for i := range stories {
		if stories[i].name == name {
			return &stories[i], true
		}
	}
	return nil, false
}
