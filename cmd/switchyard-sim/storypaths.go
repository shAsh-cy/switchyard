package main

import (
	"github.com/shAsh-cy/switchyard/internal/core"
)

// This file recognises the protocol paths of the focused stories in a
// recorded trace. Every detector reads only observed events (transitions,
// sends, deliveries, drops, crashes, restarts, violations); none of them
// re-derives what the protocol would do.

// txnFacts collects what the events say about one transaction.
type txnFacts struct {
	// sw lists the switch's states in order of its transitions.
	sw []core.SwitchState
	// psp is the PSP's last state.
	psp core.PSPState
	// payer and payee are the banks the switch sent DebitReserve and
	// Credit to.
	payer, payee core.NodeID
	// dropped counts dropped messages per kind.
	dropped [256]int
	// posted counts postings per request kind.
	posted [256]int
	// creditCancelled is set when the beneficiary bank recorded the cancel
	// tombstone (credit side NONE -> CREDIT_CANCELLED).
	creditCancelled bool
	// alreadyCredited is set when the switch left CREDIT_UNCERTAIN for
	// CREDIT_POSTED on a delivered ALREADY_CREDITED cancel result.
	alreadyCredited bool
}

// traceFacts indexes a trace for the detectors.
type traceFacts struct {
	events []core.Event
	txns   map[core.TxnID]*txnFacts
	// faulty is set when any network, crash, partition, or clock fault
	// shows in the trace.
	faulty bool
}

func (f *traceFacts) txn(id core.TxnID) *txnFacts {
	t := f.txns[id]
	if t == nil {
		t = &txnFacts{}
		f.txns[id] = t
	}
	return t
}

func newTraceFacts(events []core.Event) *traceFacts {
	f := &traceFacts{events: events, txns: make(map[core.TxnID]*txnFacts)}
	for i := range events {
		f.add(&events[i])
	}
	return f
}

func (f *traceFacts) add(e *core.Event) {
	switch e.Kind {
	case core.EvTransition:
		f.transition(e)
	case core.EvSend:
		f.send(e)
	case core.EvDeliver:
		f.faulty = f.faulty || e.Flags != 0
	case core.EvDrop:
		f.faulty = true
		if e.Txn != 0 {
			f.txn(e.Txn).dropped[e.Msg]++
		}
	case core.EvPosting:
		if e.Txn != 0 {
			f.txn(e.Txn).posted[e.Msg]++
		}
	case core.EvCrash, core.EvRestart, core.EvPartition, core.EvClockJump:
		f.faulty = true
	case core.EvNone, core.EvIgnored, core.EvPrune, core.EvTimer, core.EvHeal, core.EvPhase, core.EvViolation, core.EvEnd:
	}
}

func (f *traceFacts) transition(e *core.Event) {
	t := f.txn(e.Txn)
	switch {
	case e.Node == core.NodeSwitch:
		to := core.SwitchState(e.StateTo)
		if core.SwitchState(e.StateFrom) == core.SwitchCreditUncertain && to == core.SwitchCreditPosted {
			cause := f.event(e.Cause)
			t.alreadyCredited = cause != nil && cause.Kind == core.EvDeliver &&
				cause.Msg == core.MsgCancelReply && cause.Result == core.ResultAlreadyCredited
		}
		t.sw = append(t.sw, to)
	case e.Node == core.NodePSP:
		t.psp = core.PSPState(e.StateTo)
	case e.Node.IsBank() && core.CreditState(e.StateTo) == core.CreditCancelled && e.StateFrom == 0:
		t.creditCancelled = true
	}
}

func (f *traceFacts) send(e *core.Event) {
	if e.Node != core.NodeSwitch {
		return
	}
	if e.Msg == core.MsgDebitReserve {
		f.txn(e.Txn).payer = e.Peer
	}
	if e.Msg == core.MsgCredit {
		f.txn(e.Txn).payee = e.Peer
	}
}

// event returns the event with sequence number seq, or nil.
func (f *traceFacts) event(seq uint64) *core.Event {
	if seq == 0 || seq > uint64(len(f.events)) {
		return nil
	}
	return &f.events[seq-1]
}

// path reports whether the switch went through exactly states, in order.
func (t *txnFacts) path(states ...core.SwitchState) bool {
	if len(t.sw) != len(states) {
		return false
	}
	for i, s := range states {
		if t.sw[i] != s {
			return false
		}
	}
	return true
}

// detectClean finds a payment between two banks that completes in a run
// without any fault.
func detectClean(f *traceFacts) (core.TxnID, bool) {
	if f.faulty {
		return 0, false
	}
	return f.first(func(t *txnFacts) bool {
		return t.crossBank() && t.psp == core.PSPCompleted &&
			t.path(core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditPosted, core.SwitchCompleted)
	})
}

// detectLostCredit finds a payment whose Credit was lost and never applied:
// the credit deadline fired, the cancel left a tombstone, and the debit was
// voided.
func detectLostCredit(f *traceFacts) (core.TxnID, bool) {
	return f.first(func(t *txnFacts) bool {
		return t.crossBank() && t.dropped[core.MsgCredit] > 0 && t.posted[core.MsgCredit] == 0 && t.creditCancelled &&
			t.psp == core.PSPReversed &&
			t.path(core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditUncertain,
				core.SwitchReversalPending, core.SwitchReversed)
	})
}

// detectAlreadyCredited finds a payment whose credit was applied but whose
// CREDITED result was lost: the credit deadline fired, the cancel was
// answered ALREADY_CREDITED, and the payment completed.
func detectAlreadyCredited(f *traceFacts) (core.TxnID, bool) {
	return f.first(func(t *txnFacts) bool {
		return t.crossBank() && t.dropped[core.MsgCreditReply] > 0 && t.posted[core.MsgCredit] == 1 && t.alreadyCredited &&
			t.psp == core.PSPCompleted &&
			t.path(core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditUncertain,
				core.SwitchCreditPosted, core.SwitchCompleted)
	})
}

// detectRecoveredSend finds a switch step whose transition committed but
// which crashed before it sent anything, followed by a restart whose
// recovery sent the transaction's request from the outbox. The payment
// must still complete or reverse.
func detectRecoveredSend(f *traceFacts) (core.TxnID, bool) {
	for i := range f.events {
		c := &f.events[i]
		if c.Kind != core.EvCrash || c.Node != core.NodeSwitch || c.Flags&core.FlagMidStep == 0 || c.Flags&core.FlagTorn != 0 {
			continue
		}
		txn, ok := f.committedUnsent(i)
		if !ok || !f.resent(i, txn) {
			continue
		}
		if t := f.txn(txn); t.crossBank() && (t.psp == core.PSPCompleted || t.psp == core.PSPReversed) {
			return txn, true
		}
	}
	return 0, false
}

// committedUnsent looks at the step that crashed at events[i]: it returns
// the transaction of a non-terminal switch transition the step committed,
// provided the step sent nothing.
func (f *traceFacts) committedUnsent(i int) (core.TxnID, bool) {
	root := f.events[i].Cause
	var txn core.TxnID
	for j := i - 1; j >= 0 && f.events[j].Cause == root; j-- {
		e := &f.events[j]
		switch {
		case e.Node != core.NodeSwitch:
			return 0, false
		case e.Kind == core.EvSend:
			return 0, false
		case e.Kind == core.EvTransition && !core.SwitchState(e.StateTo).Terminal():
			txn = e.Txn
		}
	}
	return txn, txn != 0
}

// resent reports whether the first switch restart after events[i] sent a
// request of txn while recovering.
func (f *traceFacts) resent(i int, txn core.TxnID) bool {
	for j := i + 1; j < len(f.events); j++ {
		r := &f.events[j]
		if r.Kind != core.EvRestart || r.Node != core.NodeSwitch {
			continue
		}
		for k := j + 1; k < len(f.events) && f.events[k].Cause == r.Seq; k++ {
			e := &f.events[k]
			if e.Kind == core.EvSend && e.Node == core.NodeSwitch && e.Txn == txn {
				return true
			}
		}
		return false
	}
	return false
}

// detectMoneyCreated finds a run that ends with an I3 violation that
// created money, for the caught-bug story.
func detectMoneyCreated(f *traceFacts) (core.TxnID, bool) {
	for i := range f.events {
		e := &f.events[i]
		if e.Kind == core.EvViolation && core.InvariantID(e.Result) == core.InvI3 && e.Amount > 0 && f.txn(e.Txn).crossBank() {
			return e.Txn, true
		}
	}
	return 0, false
}

// crossBank reports whether the payment moves money between two banks. A
// story about a payment within one bank draws both ends of every message on
// one lane, which is hard to follow.
func (t *txnFacts) crossBank() bool {
	return t.payer >= core.FirstBank && t.payee >= core.FirstBank && t.payer != t.payee
}

// first returns the lowest transaction for which match holds.
func (f *traceFacts) first(match func(t *txnFacts) bool) (core.TxnID, bool) {
	var best core.TxnID
	for id, t := range f.txns {
		if id != 0 && match(t) && (best == 0 || id < best) {
			best = id
		}
	}
	return best, best != 0
}
