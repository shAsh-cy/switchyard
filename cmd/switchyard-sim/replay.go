package main

import (
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// timelineEvent is one event of a replayed timeline.
type timelineEvent struct {
	Seq    uint64 `json:"seq"`
	TimeNs int64  `json:"timeNs"`
	Cause  uint64 `json:"cause"`
	Kind   string `json:"kind"`
	Node   string `json:"node"`
	Txn    uint64 `json:"txn"`
	Text   string `json:"text"`
}

// replaySummary is a decoded trace, for humans and for --json.
type replaySummary struct {
	Source        string           `json:"source"`
	Seed          uint64           `json:"seed"`
	Mutations     uint64           `json:"mutationBits"`
	ProfileDigest string           `json:"profileDigest"`
	Nodes         int              `json:"nodes"`
	Banks         int              `json:"banks"`
	Records       int              `json:"records"`
	SHA256        string           `json:"sha256"`
	Events        []timelineEvent  `json:"events"`
	Violation     *violationReport `json:"violation"`
}

func (r *replaySummary) violated() bool { return r.Violation != nil }

func (r *replaySummary) print(w *textWriter) {
	w.printf("%s: seed %d, mutation bits %#x, profile digest %s, %d nodes, %d banks, %d records, sha256 %s\n",
		r.Source, r.Seed, r.Mutations, r.ProfileDigest, r.Nodes, r.Banks, r.Records, r.SHA256)
	for _, e := range r.Events {
		w.printf("%s\n", e.Text)
	}
	if r.Violation != nil {
		r.Violation.print(w)
	}
}

// txnFilter is the optional --txn flag.
type txnFilter struct {
	txn core.TxnID
	set bool
}

func (f *txnFilter) String() string { return strconv.FormatUint(uint64(f.txn), 10) }

func (f *txnFilter) Set(s string) error {
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return fmt.Errorf("txn %q: %w", s, err)
	}
	f.txn, f.set = core.TxnID(v), true
	return nil
}

func cmdReplay(args []string, e *env) int {
	fs := newFlagSet("replay", "Print the timeline of a seed, rerun in record mode, or of a trace file.", e)
	var sf simFlags
	sf.registerSeed(fs)
	sf.register(fs)
	file := fs.String("trace", "", "read the trace from `FILE` instead of running a seed")
	var filter txnFilter
	fs.Var(&filter, "txn", "show only events of this transaction")
	var format outputFormat
	registerJSON(fs, &format)
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	var r *replaySummary
	var err error
	if *file != "" {
		r, err = replayFile(fs, *file)
	} else {
		r, err = replaySeed(&sf)
	}
	if err != nil {
		return fail(e, "replay", err)
	}
	r.filter(filter)
	return finish(e, "replay", format, r)
}

func replayFile(fs *flag.FlagSet, name string) (*replaySummary, error) {
	conflict := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name != "trace" && f.Name != "txn" && f.Name != "json" {
			conflict = true
		}
	})
	if conflict {
		return nil, fmt.Errorf("%w: --trace cannot be combined with seed or world flags", errUsage)
	}
	b, err := os.ReadFile(filepath.Clean(name)) //nolint:gosec // reading the file the user named is the purpose of --trace
	if err != nil {
		return nil, fmt.Errorf("read trace: %w", err)
	}
	r, err := decodeTimeline(name, b)
	if err != nil {
		return nil, err
	}
	r.Violation, err = violationInTrace(b, "switchyard-sim replay --trace "+name)
	return r, err
}

func replaySeed(sf *simFlags) (*replaySummary, error) {
	opts, err := sf.options()
	if err != nil {
		return nil, err
	}
	opts.Mode = sim.ModeRecord
	out, err := world.Run(opts)
	if err != nil {
		return nil, err
	}
	r, err := decodeTimeline("seed "+strconv.FormatUint(opts.Seed, 10), out.Trace)
	if err != nil {
		return nil, err
	}
	if v := out.Result.Violation; v != nil {
		r.Violation = investigate(opts, v, out.Trace)
	}
	return r, nil
}

func decodeTimeline(source string, b []byte) (*replaySummary, error) {
	d, err := trace.NewDecoder(b)
	if err != nil {
		return nil, fmt.Errorf("decode trace: %w", err)
	}
	h := d.Header()
	sum := trace.Hash(b)
	r := &replaySummary{
		Source: source, Seed: h.Seed, Mutations: h.Mutations, ProfileDigest: world.Hex64(h.ProfileDigest),
		Nodes: int(h.Nodes), Banks: int(h.Banks), Records: d.Len(), SHA256: hex.EncodeToString(sum[:]),
		Events: make([]timelineEvent, 0, d.Len()),
	}
	for ev := range d.All() {
		r.Events = append(r.Events, timelineEvent{
			Seq: ev.Seq, TimeNs: int64(ev.Time), Cause: ev.Cause, Kind: ev.Kind.String(),
			Node: ev.Node.String(), Txn: uint64(ev.Txn), Text: trace.Describe(ev),
		})
	}
	return r, nil
}

// filter keeps only the events of one transaction when --txn is given.
func (r *replaySummary) filter(f txnFilter) {
	if !f.set {
		return
	}
	kept := r.Events[:0]
	for _, ev := range r.Events {
		if core.TxnID(ev.Txn) == f.txn {
			kept = append(kept, ev)
		}
	}
	r.Events = kept
}

// violationInTrace reports the first Violation record of a trace, with the
// causal chain of the event that exposed it.
func violationInTrace(b []byte, reproduce string) (*violationReport, error) {
	d, err := trace.NewDecoder(b)
	if err != nil {
		return nil, fmt.Errorf("decode trace: %w", err)
	}
	for ev := range d.All() {
		if ev.Kind != core.EvViolation {
			continue
		}
		v := core.Violation{Invariant: core.InvariantID(ev.Result), Seq: ev.Cause, Time: ev.Time,
			Node: ev.Node, Txn: ev.Txn, Amount: ev.Amount, Detail: "recorded in the trace as event " +
				strconv.FormatUint(ev.Seq, 10)}
		rep := newViolationReport(d.Header().Seed, &v, reproduce)
		rep.Confirmed = true
		if err := rep.addChain(b, ev.Seq); err != nil {
			rep.Note = "cannot extract the causal chain: " + err.Error()
		}
		return rep, nil
	}
	return nil, nil
}
