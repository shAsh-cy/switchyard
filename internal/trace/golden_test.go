package trace_test

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

var update = flag.Bool("update", false, "rewrite the generated golden files in testdata/trace")

// allKindsHeader is the header of all_kinds.bin.
var allKindsHeader = trace.Header{Seed: 42, Mutations: 1<<1 | 1<<4, ProfileDigest: 0x0123456789abcdef, Nodes: 5, Banks: 2}

// allKindsEvents is a short synthetic run that uses every EventKind, with
// fields filled as docs/TRACE_FORMAT.md specifies per kind. It is not a
// protocol-correct run; it exists to exercise every field of every kind.
func allKindsEvents() []core.Event {
	bank1, bank2 := core.BankNode(0), core.BankNode(1)
	payer := core.NewAccountID(bank1, 16)
	payee := core.NewAccountID(bank2, 17)
	ms := int64(core.Millisecond)
	return []core.Event{
		{Seq: 1, Time: 0, Kind: core.EvPhase, Result: core.Result(core.PhaseFault)},
		{Seq: 2, Time: 0, Kind: core.EvPosting, Node: bank1, Amount: 1_000_000,
			Account: core.NewAccountID(bank1, core.AcctFunding), Account2: payer, Msg: core.MsgOpenAccount},
		{Seq: 3, Time: core.Time(1 * ms), Kind: core.EvSend, Node: core.NodeClient, Peer: core.NodePSP,
			Msg: core.MsgClientPay, MsgID: 1, Amount: 50000, Account: 0xfeedface, Account2: 0xc0ffee},
		{Seq: 4, Time: core.Time(2 * ms), Cause: 3, Kind: core.EvDeliver, Node: core.NodePSP, Peer: core.NodeClient,
			Msg: core.MsgClientPay, MsgID: 1, Flags: core.FlagDuplicate | core.FlagDelayed | core.FlagReordered},
		{Seq: 5, Time: core.Time(2 * ms), Cause: 4, Kind: core.EvTransition, Node: core.NodePSP, Txn: 7,
			StateFrom: 0, StateTo: core.PSPSubmitted.Code()},
		{Seq: 6, Time: core.Time(2 * ms), Cause: 4, Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeSwitch,
			Msg: core.MsgPay, MsgID: core.MsgIDFor(7, core.StepPay), Txn: 7, Amount: 50000, Account: payer, Account2: payee},
		{Seq: 7, Time: core.Time(3 * ms), Cause: 6, Kind: core.EvDrop, Node: core.NodeSwitch, Peer: core.NodePSP,
			Msg: core.MsgPay, MsgID: core.MsgIDFor(7, core.StepPay), Txn: 7},
		{Seq: 8, Time: core.Time(4 * ms), Kind: core.EvTimer, Node: core.NodePSP, Txn: 7,
			Result: core.Result(core.TimerRetry)},
		{Seq: 9, Time: core.Time(5 * ms), Kind: core.EvPosting, Node: bank1, Txn: 7, Amount: 50000,
			Account: payer, Account2: core.NewAccountID(bank1, core.AcctHolds), Msg: core.MsgDebitReserve, Cause: 8},
		{Seq: 10, Time: core.Time(5 * ms), Cause: 9, Kind: core.EvSend, Node: bank1, Peer: core.NodeSwitch,
			Msg: core.MsgReserveReply, MsgID: core.MsgIDFor(7, core.StepReserve), Txn: 7, Amount: 50000,
			StateFrom: core.StateCode(core.ReasonNone), StateTo: core.StateCode(core.StatusPending),
			Result: core.ResultReserved},
		{Seq: 11, Time: core.Time(6 * ms), Kind: core.EvIgnored, Node: core.NodeSwitch, Peer: bank1,
			Msg: core.MsgReserveReply, MsgID: core.MsgIDFor(7, core.StepReserve), Txn: 7, Result: core.ResultDeclined},
		{Seq: 12, Time: core.Time(7 * ms), Kind: core.EvCrash, Node: core.NodeSwitch, Flags: core.FlagTorn | core.FlagMidStep},
		{Seq: 13, Time: core.Time(8 * ms), Kind: core.EvRestart, Node: core.NodeSwitch},
		{Seq: 14, Time: core.Time(9 * ms), Kind: core.EvPartition, Node: core.NodeSwitch, Peer: bank2,
			Flags: core.FlagAsymmetric},
		{Seq: 15, Time: core.Time(10 * ms), Kind: core.EvClockJump, Node: bank2, Amount: core.Paise(-250 * ms)},
		{Seq: 16, Time: core.Time(11 * ms), Kind: core.EvHeal, Node: core.NodeSwitch, Peer: bank2},
		{Seq: 17, Time: core.Time(12 * ms), Kind: core.EvTransition, Node: core.NodeSwitch, Txn: 7,
			StateFrom: core.SwitchReversalPending.Code(), StateTo: core.SwitchDebitReserved.Code(), Cause: 11},
		{Seq: 18, Time: core.Time(12 * ms), Cause: 17, Kind: core.EvViolation, Node: core.NodeSwitch, Txn: 7,
			Amount: 50000, Result: core.Result(core.InvI5)},
		{Seq: 19, Time: core.Time(13 * ms), Kind: core.EvPrune, Node: bank1, Txn: 7,
			StateFrom: core.DebitCommitted.Code()},
		{Seq: 20, Time: core.Time(14 * ms), Kind: core.EvEnd, Account: 0x8badf00d12345678},
	}
}

// goldenEvent is the JSON form of one record. Fields of 8 bytes are decimal
// strings because JavaScript numbers cannot hold every uint64 exactly.
type goldenEvent struct {
	Seq       string `json:"seq"`
	Time      string `json:"time"`
	Cause     string `json:"cause"`
	Txn       string `json:"txn"`
	MsgID     string `json:"msgId"`
	Amount    string `json:"amount"`
	Account   string `json:"account"`
	Account2  string `json:"account2"`
	Kind      uint8  `json:"kind"`
	KindName  string `json:"kindName"`
	Node      uint8  `json:"node"`
	Peer      uint8  `json:"peer"`
	Msg       uint8  `json:"msg"`
	StateFrom uint8  `json:"stateFrom"`
	StateTo   uint8  `json:"stateTo"`
	Result    uint8  `json:"result"`
	Flags     uint8  `json:"flags"`
}

type goldenHeader struct {
	Seed          string `json:"seed"`
	Mutations     string `json:"mutations"`
	ProfileDigest string `json:"profileDigest"`
	Nodes         uint8  `json:"nodes"`
	Banks         uint8  `json:"banks"`
}

type goldenFile struct {
	File      string        `json:"file"`
	SHA256    string        `json:"sha256"`
	Header    goldenHeader  `json:"header"`
	Records   int           `json:"records"`
	Events    []goldenEvent `json:"events"`
	Generator string        `json:"generator"`
}

func u64(v uint64) string { return strconv.FormatUint(v, 10) }
func i64(v int64) string  { return strconv.FormatInt(v, 10) }

func toGolden(name string, file []byte, d *trace.Decoder) goldenFile {
	h := d.Header()
	sum := trace.Hash(file)
	g := goldenFile{
		File:   name,
		SHA256: hexString(sum[:]),
		Header: goldenHeader{Seed: u64(h.Seed), Mutations: u64(h.Mutations),
			ProfileDigest: u64(h.ProfileDigest), Nodes: h.Nodes, Banks: h.Banks},
		Records:   d.Len(),
		Generator: "go test ./internal/trace -run TestAllKindsGolden -update",
	}
	for e := range d.All() {
		g.Events = append(g.Events, goldenEvent{
			Seq: u64(e.Seq), Time: i64(int64(e.Time)), Cause: u64(e.Cause), Txn: u64(uint64(e.Txn)),
			MsgID: u64(uint64(e.MsgID)), Amount: i64(int64(e.Amount)), Account: u64(uint64(e.Account)),
			Account2: u64(uint64(e.Account2)), Kind: uint8(e.Kind), KindName: e.Kind.String(),
			Node: uint8(e.Node), Peer: uint8(e.Peer), Msg: uint8(e.Msg), StateFrom: uint8(e.StateFrom),
			StateTo: uint8(e.StateTo), Result: uint8(e.Result), Flags: e.Flags,
		})
	}
	return g
}

// TestAllKindsGolden checks testdata/trace/all_kinds.bin and its JSON
// description against the encoder. Run with -update to regenerate both.
func TestAllKindsGolden(t *testing.T) {
	events := allKindsEvents()
	seen := map[core.EventKind]bool{}
	r := trace.NewRecorder(allKindsHeader, len(events))
	for i := range events {
		seen[events[i].Kind] = true
		r.Observe(&events[i])
	}
	for k := core.EvTransition; k <= core.EvEnd; k++ {
		if k.String() != "UNKNOWN" && !seen[k] {
			t.Fatalf("event kind %s is not covered", k)
		}
	}
	file := r.Bytes()
	d, err := trace.NewDecoder(file)
	if err != nil {
		t.Fatal(err)
	}
	desc, err := json.MarshalIndent(toGolden("all_kinds.bin", file, d), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	desc = append(desc, '\n')
	binPath := filepath.Join(goldenDir, "all_kinds.bin")
	jsonPath := filepath.Join(goldenDir, "all_kinds.json")
	if *update {
		writeGolden(t, binPath, file)
		writeGolden(t, jsonPath, desc)
	}
	compareGolden(t, binPath, file)
	compareGolden(t, jsonPath, desc)
}

func writeGolden(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func compareGolden(t *testing.T, path string, want []byte) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run with -update to create it)", err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s differs from the encoder output; run with -update if the change is intended", path)
	}
}
