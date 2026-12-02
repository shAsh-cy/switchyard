package main

import (
	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// chainEvent is one event of a causal chain.
type chainEvent struct {
	Seq  uint64 `json:"seq"`
	Text string `json:"text"`
}

// violationReport describes a violation for humans and for --json.
type violationReport struct {
	Seed        uint64       `json:"seed"`
	Invariant   string       `json:"invariant"`
	InvariantID int          `json:"invariantId"`
	Detail      string       `json:"detail"`
	Seq         uint64       `json:"seq"`
	TimeNs      int64        `json:"timeNs"`
	Time        string       `json:"time"`
	Node        string       `json:"node"`
	Txn         uint64       `json:"txn"`
	AmountPaise int64        `json:"amountPaise"`
	Confirmed   bool         `json:"confirmed"`
	Note        string       `json:"note,omitempty"`
	Chain       []chainEvent `json:"chain"`
	Repro       string       `json:"repro"`
}

func newViolationReport(seed uint64, v *core.Violation, repro string) *violationReport {
	return &violationReport{
		Seed: seed, Invariant: v.Invariant.String(), InvariantID: int(v.Invariant), Detail: v.Detail,
		Seq: v.Seq, TimeNs: int64(v.Time), Time: trace.FormatTime(v.Time), Node: v.Node.String(),
		Txn: uint64(v.Txn), AmountPaise: int64(v.Amount), Chain: []chainEvent{}, Repro: repro,
	}
}

// investigate builds the report for a violation found with opts. Without a
// trace it reruns the seed in record mode, which confirms that the
// violation reproduces and yields the causal chain.
func investigate(opts world.Options, v *core.Violation, file []byte) *violationReport {
	rep := newViolationReport(opts.Seed, v, repro(opts))
	if file == nil {
		rec := opts
		rec.Mode = sim.ModeRecord
		out, err := world.Run(rec)
		if err != nil {
			rep.Note = "the record-mode rerun failed: " + err.Error()
			return rep
		}
		again := out.Result.Violation
		if again == nil || again.Invariant != v.Invariant || again.Seq != v.Seq {
			rep.Note = "the record-mode rerun did not reproduce this violation, which means the run is not deterministic"
			return rep
		}
		file = out.Trace
	}
	rep.Confirmed = true
	if err := rep.addChain(file, v.Seq); err != nil {
		rep.Note = "cannot extract the causal chain: " + err.Error()
	}
	return rep
}

// addChain walks causes back from seq to a root event.
func (r *violationReport) addChain(file []byte, seq uint64) error {
	if seq == 0 {
		return nil
	}
	d, err := trace.NewDecoder(file)
	if err != nil {
		return err
	}
	chain, err := d.Chain(seq)
	if err != nil {
		return err
	}
	for i := range chain {
		r.Chain = append(r.Chain, chainEvent{Seq: chain[i].Seq, Text: trace.Describe(&chain[i])})
	}
	return nil
}

// print writes the report for humans.
func (r *violationReport) print(w *textWriter) {
	w.printf("VIOLATION %s at %s (event %d)\n", r.Invariant, r.Time, r.Seq)
	w.printf("  %s\n", r.Detail)
	w.printf("  node %s, txn %d, amount %s INR\n", r.Node, r.Txn, core.Paise(r.AmountPaise))
	if r.Note != "" {
		w.printf("  note: %s\n", r.Note)
	}
	if len(r.Chain) > 0 {
		w.printf("causal chain, root first:\n")
		for _, c := range r.Chain {
			w.printf("  %s\n", c.Text)
		}
	}
	w.printf("reproduce: %s\n", r.Repro)
}
