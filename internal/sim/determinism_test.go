package sim

import (
	"bytes"
	"encoding/binary"
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

type runDigest struct {
	trace  [32]byte
	events uint64
	hash   uint64
	stores []byte
	res    Result
}

// recordRun runs seed in record mode and digests the stamped event stream
// and the raw contents of every store.
func recordRun(t *testing.T, seed uint64, profile string) runDigest {
	t.Helper()
	rec := newHashRecorder(false)
	var d runDigest
	c := baseConfig(seed, profile, newFakeMonitor())
	c.Mode = ModeRecord
	c.Recorder = rec
	c.StateHash = func(stores []core.Storage) uint64 {
		for _, s := range stores {
			d.stores = append(d.stores, s.(*walStore).log...)
			d.stores = binary.LittleEndian.AppendUint64(d.stores, uint64(len(s.(*walStore).log)))
		}
		return fnvStateHash(stores)
	}
	res, err := Run(c)
	if err != nil {
		t.Fatalf("seed %d: %v", seed, err)
	}
	if uint64(rec.n) != res.Events {
		t.Fatalf("recorded %d events, result says %d", rec.n, res.Events)
	}
	d.trace, d.events, d.hash, d.res = rec.sum(), res.Events, res.StateHash, res
	return d
}

func TestDeterminismSameSeed(t *testing.T) {
	for _, profile := range []string{ProfileSwarm, ProfileLossy, ProfileCrashy, ProfileClocks, ProfilePartitions, ProfileRetention} {
		for seed := uint64(1); seed <= 4; seed++ {
			a := recordRun(t, seed, profile)
			b := recordRun(t, seed, profile)
			if a.trace != b.trace || a.events != b.events || a.hash != b.hash || !bytes.Equal(a.stores, b.stores) {
				t.Fatalf("%s seed %d: runs differ (events %d/%d, hash %x/%x)", profile, seed, a.events, b.events, a.hash, b.hash)
			}
			if a.res.ProfileDigest != b.res.ProfileDigest || a.res.ProfileSummary != b.res.ProfileSummary {
				t.Fatalf("%s seed %d: profiles differ", profile, seed)
			}
		}
	}
}

func TestDeterminismDifferentSeedsDiffer(t *testing.T) {
	a := recordRun(t, 1, ProfileSwarm)
	b := recordRun(t, 2, ProfileSwarm)
	if a.trace == b.trace || a.hash == b.hash {
		t.Fatal("seeds 1 and 2 produced the same trace or state hash")
	}
}

func TestDeterminismCheckModeMatchesRecordMode(t *testing.T) {
	rec := recordRun(t, 9, ProfileSwarm)
	m := newFakeMonitor()
	res, err := Run(baseConfig(9, ProfileSwarm, m))
	if err != nil {
		t.Fatal(err)
	}
	if res.Events != rec.events || res.StateHash != rec.hash {
		t.Fatalf("check mode: %d events hash %x; record mode: %d events hash %x", res.Events, res.StateHash, rec.events, rec.hash)
	}
	// Check mode feeds the monitor but never the recorder.
	c := baseConfig(9, ProfileSwarm, newFakeMonitor())
	r := newHashRecorder(false)
	c.Recorder = r
	if _, err := Run(c); err != nil || r.n != 0 {
		t.Fatalf("check mode recorded %d events (err %v)", r.n, err)
	}
}

func TestSwarmProfilesVary(t *testing.T) {
	digests := map[uint64]bool{}
	families := map[[4]bool]bool{}
	grouped := 0
	for seed := uint64(1); seed <= 64; seed++ {
		st := NewStreams(seed)
		p, err := NewProfile(ProfileSwarm, &st.Swarm, &st.Group)
		if err != nil {
			t.Fatal(err)
		}
		digests[p.Digest()] = true
		families[[4]bool{p.LossPPM > 0, p.PartitionEvery > 0, p.CrashEvery > 0, p.JumpEvery > 0}] = true
		if p.Grouped() {
			grouped++
		}
	}
	if grouped < 16 || grouped > 48 {
		t.Fatalf("%d of 64 swarm profiles group, want about half", grouped)
	}
	if len(digests) != 64 {
		t.Fatalf("only %d distinct profiles in 64 seeds", len(digests))
	}
	if len(families) < 12 {
		t.Fatalf("only %d of 16 family combinations in 64 seeds", len(families))
	}
	calm, _ := NewProfile(ProfileCalm, NewRand(1), NewRand(2))
	if calm.LossPPM != 0 || calm.CrashEvery != 0 || calm.PartitionEvery != 0 || calm.JumpEvery != 0 ||
		calm.StoragePPM != 0 || calm.Grouped() {
		t.Fatalf("calm profile has faults: %+v", calm)
	}
	if _, err := NewProfile("bogus", NewRand(1), NewRand(2)); !errors.Is(err, ErrConfig) {
		t.Fatalf("bogus profile: %v", err)
	}
}

func TestMaxEventsStopsRun(t *testing.T) {
	m := newFakeMonitor()
	c := baseConfig(1, ProfileSwarm, m)
	c.MaxEvents = 200
	res, err := Run(c)
	if !errors.Is(err, ErrMaxEvents) {
		t.Fatalf("err = %v", err)
	}
	if res.Events < 200 || res.Events > 260 {
		t.Fatalf("events = %d", res.Events)
	}
	if last := m.evs[len(m.evs)-1]; last.Kind != core.EvEnd || res.StateHash == 0 {
		t.Fatalf("last event %v, hash %x", last.Kind, res.StateHash)
	}
}

func TestViolationStopsRun(t *testing.T) {
	m := newFakeMonitor()
	m.violateAt = 300
	res, err := Run(baseConfig(1, ProfileSwarm, m))
	if err != nil {
		t.Fatal(err)
	}
	if res.Violation == nil || res.Violation.Invariant != core.InvI4 {
		t.Fatalf("violation = %v", res.Violation)
	}
	n := len(m.evs)
	viol, end := m.evs[n-2], m.evs[n-1]
	if viol.Kind != core.EvViolation || end.Kind != core.EvEnd {
		t.Fatalf("last events %v, %v", viol.Kind, end.Kind)
	}
	if viol.Result != core.Result(core.InvI4) || viol.Txn != 7 || viol.Amount != 99 || viol.Cause != res.Violation.Seq {
		t.Fatalf("violation event %+v", viol)
	}
	if m.finals != 0 || res.Events > 400 {
		t.Fatalf("run continued after the violation: finals %d, events %d", m.finals, res.Events)
	}
	if end.Account != core.AccountID(res.StateHash) {
		t.Fatal("End does not carry the state hash")
	}
}

func TestAuditCadence(t *testing.T) {
	m := newFakeMonitor()
	c := baseConfig(2, ProfileCrashy, m)
	c.AuditEvery = 100
	res, err := Run(c)
	if err != nil {
		t.Fatal(err)
	}
	lo, hi := int(res.Events/100)-1, int(res.Events/100)+1
	if m.audits < lo || m.audits > hi {
		t.Fatalf("%d audits for %d events", m.audits, res.Events)
	}
}

func TestLivenessBoundEndsRun(t *testing.T) {
	// A monitor that never settles makes the quiesce phase run to its bound.
	m := &neverSettled{fakeMonitor: newFakeMonitor()}
	c := baseConfig(1, ProfileCalm, m)
	c.FaultPhase = core.Second
	c.Liveness = 3 * core.Second
	res, err := Run(c)
	if err != nil {
		t.Fatal(err)
	}
	if res.End != core.Time(4*core.Second) || m.finals != 1 {
		t.Fatalf("end %d, finals %d", res.End, m.finals)
	}
}

type neverSettled struct{ *fakeMonitor }

func (neverSettled) Settled() bool { return false }

func TestWorkloadMix(t *testing.T) {
	m := newFakeMonitor()
	c := baseConfig(4, ProfileLossy, m)
	c.FaultPhase = DefaultFaultPhase // long enough for client retries
	if _, err := Run(c); err != nil {
		t.Fatal(err)
	}
	type sent struct {
		id core.MsgID
		fp core.Fingerprint
	}
	first := map[core.IdemKey]sent{}
	ids := map[core.MsgID]int{}
	var intra, unknown, dups, reuse, retries, overMax int
	for _, e := range m.evs {
		if e.Kind != core.EvSend || e.Msg != core.MsgClientPay {
			continue
		}
		if e.Amount < 1 || e.Amount > core.MaxPaymentAmount {
			overMax++
		}
		ids[e.MsgID]++
		if ids[e.MsgID] == 2 {
			retries++
		}
		key, fp := core.IdemKey(e.Account), core.Fingerprint(e.Account2)
		if f, ok := first[key]; ok && f.id != e.MsgID {
			if f.fp == fp {
				dups++
			} else {
				reuse++
			}
			continue
		}
		first[key] = sent{id: e.MsgID, fp: fp}
	}
	for _, e := range m.evs {
		if e.Kind == core.EvSend && e.Msg == core.MsgPay {
			if e.Account.Bank() == e.Account2.Bank() {
				intra++
			}
			if e.Account2.Number() >= core.FirstCustomerAccount+DefaultAccountsPerBank {
				unknown++
			}
		}
	}
	if intra == 0 || unknown == 0 || dups == 0 || reuse == 0 || retries == 0 || overMax != 0 {
		t.Fatalf("intra-bank %d, unknown payee %d, duplicates %d, key reuse %d, retries %d, out of range %d",
			intra, unknown, dups, reuse, retries, overMax)
	}
}
