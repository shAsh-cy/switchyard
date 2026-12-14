package sim

import (
	"encoding/binary"
	"fmt"
	"strconv"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Profile is the fault profile of one run. Each fault family is off when its
// rate or interval is zero. A Profile is derived once per run, before the
// first event, and never changes; the heal phase switches faults off in the
// simulator instead.
type Profile struct {
	// Network: every link draws a base latency in [LatencyMin, LatencyMax]
	// and adds a uniform jitter in [0, Jitter] per message.
	LatencyMin core.Duration
	LatencyMax core.Duration
	Jitter     core.Duration
	// SpikePPM delays a message by up to SpikeMax beyond its base latency.
	SpikePPM PPM
	SpikeMax core.Duration
	// LossPPM drops a message.
	LossPPM PPM
	// DupPPM delivers a second copy with its own delay.
	DupPPM PPM
	// ReorderPPM holds a message back by up to ReorderMax so that later
	// messages on the same link overtake it.
	ReorderPPM PPM
	ReorderMax core.Duration
	// PartitionEvery is the mean interval between partitions; each lasts up
	// to PartitionMax. AsymmetricPPM makes a partition one-directional.
	PartitionEvery core.Duration
	PartitionMax   core.Duration
	AsymmetricPPM  PPM
	// CrashEvery is the mean interval between node crashes at event
	// boundaries. A crashed node restarts after a downtime in
	// [DowntimeMin, DowntimeMax].
	CrashEvery  core.Duration
	DowntimeMin core.Duration
	DowntimeMax core.Duration
	// StoragePPM crashes a node inside Storage.Update. TornPPM, BeforePPM,
	// and LatePPM split those crashes into torn writes, crashes before the
	// write, and late writes (Update reports a crash with nothing durable,
	// and the write lands up to LateMax later, possibly after the node has
	// recovered); the rest crash after the write is durable.
	StoragePPM PPM
	TornPPM    PPM
	BeforePPM  PPM
	LatePPM    PPM
	LateMax    core.Duration
	// Clocks: each node starts with an offset in [0, OffsetMax] and a drift
	// in [-DriftMaxPPM, DriftMaxPPM]. Clocks jump by up to JumpMax in either
	// direction, on average every JumpEvery.
	OffsetMax   core.Duration
	DriftMaxPPM int64
	JumpEvery   core.Duration
	JumpMax     core.Duration
	// TimeoutScalePPM scales the protocol timeouts (deadlines, the first
	// retry and poll intervals, the client deadline; see Timeouts) to this
	// fraction of their defaults, in parts per million, so that deadlines
	// fire while messages are still in flight. Zero keeps the configured timeouts. Timeouts affect liveness
	// only, so tightening them is a fault like any other.
	TimeoutScalePPM PPM
	// GroupMax, when nonzero, runs every protocol node in groups of up to
	// GroupMax inputs committed together, as the production runtime does
	// (docs/adr/0018-simulate-group-commit.md). The first input of a group
	// waits a delay drawn from [0, GroupWindow] for others to join it.
	GroupMax    int64
	GroupWindow core.Duration
	// Prune, when set, gives every protocol node a retention window
	// (core.Config.Retention), so that the nodes prune settled records
	// during the run (docs/adr/0023-prune-settled-records.md). The window
	// is derived from the profile and the protocol timeouts; see
	// RetentionWindow. A profile prunes only when no fault can make a
	// message's lifetime unbounded: it loses no messages, has no
	// partitions, and its clocks do not jump.
	Prune bool
}

// Profile names accepted by Config.Profile.
const (
	ProfileSwarm      = "swarm"
	ProfileCalm       = "calm"
	ProfileLossy      = "lossy"
	ProfilePartitions = "partitions"
	ProfileCrashy     = "crashy"
	ProfileClocks     = "clocks"
	ProfileTimeouts   = "timeouts"
	ProfileRetention  = "retention"
)

// Fault intensity bounds. Swarm profiles draw within them; named profiles
// use fixed values inside them.
const (
	latencyFloor     = 100 * core.Microsecond
	latencyCeilLo    = 1 * core.Millisecond
	latencyCeilHi    = 10 * core.Millisecond
	jitterCeil       = 2 * core.Millisecond
	spikeLo, spikeHi = PPM(5_000), PPM(50_000)
	spikeMaxLo       = 100 * core.Millisecond
	spikeMaxHi       = 2 * core.Second
	lossLo, lossHi   = PPM(5_000), PPM(200_000)
	dupLo, dupHi     = PPM(5_000), PPM(100_000)
	reordLo, reordHi = PPM(5_000), PPM(100_000)
	reorderMaxLo     = 5 * core.Millisecond
	reorderMaxHi     = 50 * core.Millisecond
	partEveryLo      = 1 * core.Second
	partEveryHi      = 6 * core.Second
	partMaxLo        = 200 * core.Millisecond
	partMaxHi        = 4 * core.Second
	asymmetricPPM    = PPM(500_000)
	crashEveryLo     = 500 * core.Millisecond
	crashEveryHi     = 5 * core.Second
	downtimeMin      = 10 * core.Millisecond
	downtimeMaxLo    = 100 * core.Millisecond
	downtimeMaxHi    = 3 * core.Second
	storageLo        = PPM(1_000)
	storageHi        = PPM(30_000)
	tornPPM          = PPM(250_000)
	beforePPM        = PPM(250_000)
	latePPM          = PPM(250_000)
	lateMaxLo        = 10 * core.Millisecond
	lateMaxHi        = 3 * core.Second
	offsetMaxLo      = 1 * core.Millisecond
	offsetMaxHi      = 10 * core.Second
	driftLo, driftHi = int64(50), int64(5_000)
	jumpEveryLo      = 1 * core.Second
	jumpEveryHi      = 6 * core.Second
	jumpMaxLo        = 10 * core.Millisecond
	jumpMaxHi        = 5 * core.Second
	// Tight timeouts scale the 2 s default deadlines down to between 5 ms
	// and 300 ms, comparable to network latency, partitions, and downtime.
	timeoutScaleLo = PPM(2_500)
	timeoutScaleHi = PPM(150_000)
	// minScaledTimeout keeps scaled retry intervals from spinning.
	minScaledTimeout = 1 * core.Millisecond
	// familyOnPPM is the chance that a swarm profile enables a family.
	familyOnPPM = PPM(500_000)
	// Groups take up to 2 to 64 inputs (64 is the runtime's default
	// drain) and wait up to 1 to 10 ms, about the cost of one to two
	// durable PostgreSQL commits.
	groupMaxLo, groupMaxHi = int64(2), int64(64)
	groupWindowLo          = 1 * core.Millisecond
	groupWindowHi          = 10 * core.Millisecond
)

// ErrProfile reports an unknown profile name.
var ErrProfile = fmt.Errorf("unknown profile: %w", ErrConfig)

// NewProfile returns the profile called name. The swarm profile, and the
// intensities of the others, are drawn from r (the swarm stream). Whether
// the swarm profile groups, and its group parameters, are drawn from group
// (the group stream), so that they do not shift any other draw.
func NewProfile(name string, r, group *Rand) (Profile, error) {
	p := Profile{}
	p.drawNetwork(r)
	switch name {
	case "", ProfileSwarm:
		p.drawSwarm(r)
		if group.Chance(familyOnPPM) {
			p.DrawGroup(group)
		}
		p.Prune = p.boundsLifetime()
	case ProfileCalm:
	case ProfileLossy:
		p.drawLossy(r)
	case ProfilePartitions:
		p.drawPartitions(r)
	case ProfileCrashy:
		p.drawCrashy(r)
	case ProfileClocks:
		p.drawClocks(r)
	case ProfileTimeouts:
		// Tight timeouts only matter while messages are delayed or lost.
		p.drawLossy(r)
		p.drawPartitions(r)
		p.drawTimeouts(r)
	case ProfileRetention:
		// Delays, duplicates, reordering, and crashes, but no loss, so
		// that nodes prune while late copies and retries are in flight.
		p.drawLossy(r)
		p.LossPPM = 0
		p.drawCrashy(r)
		p.Prune = true
	default:
		return Profile{}, fmt.Errorf("%q: %w", name, ErrProfile)
	}
	return p, nil
}

func drawDuration(r *Rand, lo, hi core.Duration) core.Duration {
	return core.Duration(r.Range(int64(lo), int64(hi)))
}

func (p *Profile) drawNetwork(r *Rand) {
	p.LatencyMin = latencyFloor
	p.LatencyMax = drawDuration(r, latencyCeilLo, latencyCeilHi)
	p.Jitter = drawDuration(r, 0, jitterCeil)
}

// drawSwarm turns each family on with probability one half. It draws the
// family switches first so that a family's switch does not depend on how
// many draws another family's intensities took.
func (p *Profile) drawSwarm(r *Rand) {
	lossy := r.Chance(familyOnPPM)
	parts := r.Chance(familyOnPPM)
	crashy := r.Chance(familyOnPPM)
	clocks := r.Chance(familyOnPPM)
	timeouts := r.Chance(familyOnPPM)
	if lossy {
		p.drawLossy(r)
	}
	if parts {
		p.drawPartitions(r)
	}
	if crashy {
		p.drawCrashy(r)
	}
	if clocks {
		p.drawClocks(r)
	}
	if timeouts {
		p.drawTimeouts(r)
	}
}

func (p *Profile) drawTimeouts(r *Rand) {
	p.TimeoutScalePPM = r.PPMRange(timeoutScaleLo, timeoutScaleHi)
}

// Timeouts returns c with its deadlines, client deadline, and first retry
// and poll intervals scaled by TimeoutScalePPM, or c unchanged when the
// family is off. Every other field of c, the retention window included, is
// kept.
//
// The retry and poll caps keep their configured values. Scaling them too
// made every payment that cannot settle (the point of several mutations)
// re-send every few milliseconds until the liveness bound: in
// `switchyard-sim run --seed 2 --mutations M08` about a hundred stuck
// payments re-sent at a cap of 2.5 ms and the run reached the simulator's
// event limit at 122 s of virtual time, without a verdict. Unscaled caps
// still let deadlines fire while messages are in flight, which is what the
// family is for, because the deadlines and the first intervals are scaled.
func (p *Profile) Timeouts(c core.Config) core.Config {
	if p.TimeoutScalePPM == 0 {
		return c
	}
	scale := func(d core.Duration) core.Duration {
		return max(d*core.Duration(p.TimeoutScalePPM)/core.Duration(Million), minScaledTimeout)
	}
	out := c
	out.ReserveDeadline = scale(c.ReserveDeadline)
	out.CreditDeadline = scale(c.CreditDeadline)
	out.RetryBase = scale(c.RetryBase)
	out.ClientDeadline = scale(c.ClientDeadline)
	out.PollBase = scale(c.PollBase)
	return out
}

// boundsLifetime reports whether the profile bounds how long a node can go
// without a message about a payment it still has a part in, which pruning
// relies on. Lost messages and partitions leave a sender retrying into
// silence for as long as they last, and a clock jump moves a node's
// retention timer by up to JumpMax. Production clocks do not jump
// (runtime.SteadyTime is monotonic).
func (p *Profile) boundsLifetime() bool {
	return p.LossPPM == 0 && p.PartitionEvery == 0 && p.JumpEvery == 0
}

// Retention window bounds. retentionSlack covers the time an input waits
// in a group and a timer fires late; driftHeadroomPPM covers clock drift,
// which is at most driftHi.
const (
	retentionSlack   = 1 * core.Second
	driftHeadroomPPM = PPM(10_000)
)

// RetentionWindow returns the retention window of a pruning profile run
// with protocol timeouts c, or zero when p does not prune.
//
// The window must exceed the longest time between two messages about a
// payment that reach a node once its record there is settled. A sender
// still waiting for an answer sends again within its longest retry or
// poll interval (c.RetryCap, c.PollCap) or the client's retry interval
// (4 s); a crash adds the sender's downtime, up to DowntimeMax, and two
// crashes in a row twice that. A message spends at most the longest
// latency, jitter, spike, and reordering hold in flight; a duplicate copy
// arrives within that of the original. The window is
//
//	2 * (max(client retry, max(RetryCap, PollCap) + DowntimeMax) + in flight) + 1 s
//
// scaled up by 1% for drift. Doubling covers two crashes of the sender
// and a delayed message behind a prompt one.
func (p *Profile) RetentionWindow(c core.Config) core.Duration {
	if !p.Prune {
		return 0
	}
	silence := max(clientRetryAfter, max(c.RetryCap, c.PollCap)+p.DowntimeMax)
	flight := p.LatencyMax + p.Jitter + p.SpikeMax + p.ReorderMax + p.GroupWindow
	w := 2*(silence+flight) + retentionSlack
	return w + w*core.Duration(driftHeadroomPPM)/core.Duration(Million)
}

// DrawGroup turns grouping on with parameters drawn from r.
func (p *Profile) DrawGroup(r *Rand) {
	p.GroupMax = r.Range(groupMaxLo, groupMaxHi)
	p.GroupWindow = drawDuration(r, groupWindowLo, groupWindowHi)
}

// Grouped reports whether nodes run in groups.
func (p *Profile) Grouped() bool { return p.GroupMax > 0 }

func (p *Profile) drawLossy(r *Rand) {
	p.SpikePPM = r.PPMRange(spikeLo, spikeHi)
	p.SpikeMax = drawDuration(r, spikeMaxLo, spikeMaxHi)
	p.LossPPM = r.PPMRange(lossLo, lossHi)
	p.DupPPM = r.PPMRange(dupLo, dupHi)
	p.ReorderPPM = r.PPMRange(reordLo, reordHi)
	p.ReorderMax = drawDuration(r, reorderMaxLo, reorderMaxHi)
}

func (p *Profile) drawPartitions(r *Rand) {
	p.PartitionEvery = drawDuration(r, partEveryLo, partEveryHi)
	p.PartitionMax = drawDuration(r, partMaxLo, partMaxHi)
	p.AsymmetricPPM = asymmetricPPM
}

func (p *Profile) drawCrashy(r *Rand) {
	p.CrashEvery = drawDuration(r, crashEveryLo, crashEveryHi)
	p.DowntimeMin = downtimeMin
	p.DowntimeMax = drawDuration(r, downtimeMaxLo, downtimeMaxHi)
	p.StoragePPM = r.PPMRange(storageLo, storageHi)
	p.TornPPM = tornPPM
	p.BeforePPM = beforePPM
	p.LatePPM = latePPM
	p.LateMax = drawDuration(r, lateMaxLo, lateMaxHi)
}

func (p *Profile) drawClocks(r *Rand) {
	p.OffsetMax = drawDuration(r, offsetMaxLo, offsetMaxHi)
	p.DriftMaxPPM = r.Range(driftLo, driftHi)
	p.JumpEvery = drawDuration(r, jumpEveryLo, jumpEveryHi)
	p.JumpMax = drawDuration(r, jumpMaxLo, jumpMaxHi)
}

// Encoding versions, the first byte of an encoded profile. A profile that
// groups is encoded as version 4, which appends the group fields; one that
// does not keeps version 3, so its digest is what it was before grouping
// existed. A profile that prunes adds profileVersionPrune to its version
// and appends a 1, so the digest of one that does not is unchanged.
const (
	profileVersion        = 3
	profileVersionGrouped = 4
	profileVersionPrune   = 2
)

// fields lists the profile values in encoding order.
func (p *Profile) fields() []int64 {
	return []int64{
		int64(p.LatencyMin), int64(p.LatencyMax), int64(p.Jitter),
		int64(p.SpikePPM), int64(p.SpikeMax), int64(p.LossPPM), int64(p.DupPPM),
		int64(p.ReorderPPM), int64(p.ReorderMax),
		int64(p.PartitionEvery), int64(p.PartitionMax), int64(p.AsymmetricPPM),
		int64(p.CrashEvery), int64(p.DowntimeMin), int64(p.DowntimeMax),
		int64(p.StoragePPM), int64(p.TornPPM), int64(p.BeforePPM), int64(p.LatePPM), int64(p.LateMax),
		int64(p.OffsetMax), p.DriftMaxPPM, int64(p.JumpEvery), int64(p.JumpMax),
		int64(p.TimeoutScalePPM),
	}
}

// AppendBinary appends the encoding of p: a version byte, then every field
// as a little-endian int64 in declaration order. The group fields are
// written only by version 4, for a profile that groups; a profile that
// prunes is encoded as version 5 or 6 and ends with a 1.
func (p *Profile) AppendBinary(dst []byte) []byte {
	fields := p.fields()
	version := byte(profileVersion)
	if p.Grouped() {
		version = profileVersionGrouped
		fields = append(fields, p.GroupMax, int64(p.GroupWindow))
	}
	if p.Prune {
		version += profileVersionPrune
		fields = append(fields, 1)
	}
	dst = append(dst, version)
	for _, v := range fields {
		dst = binary.LittleEndian.AppendUint64(dst, uint64(v))
	}
	return dst
}

// FNV-1a 64 parameters.
const (
	fnvOffset = 0xcbf29ce484222325
	fnvPrime  = 0x100000001b3
)

// FNV1a64 returns the FNV-1a 64 hash of b.
func FNV1a64(b []byte) uint64 {
	h := uint64(fnvOffset)
	for _, c := range b {
		h ^= uint64(c)
		h *= fnvPrime
	}
	return h
}

// Digest returns the FNV-1a 64 hash of the encoded profile, as recorded in
// the trace header.
func (p *Profile) Digest() uint64 { return FNV1a64(p.AppendBinary(nil)) }

// Summary describes p in one line, naming each fault family that is on.
func (p *Profile) Summary() string {
	parts := []string{"latency " + dur(p.LatencyMin) + "-" + dur(p.LatencyMax) + " jitter " + dur(p.Jitter)}
	if p.LossPPM > 0 || p.DupPPM > 0 || p.ReorderPPM > 0 || p.SpikePPM > 0 {
		parts = append(parts, "loss "+pct(p.LossPPM)+" dup "+pct(p.DupPPM)+
			" reorder "+pct(p.ReorderPPM)+" spikes "+pct(p.SpikePPM)+" up to "+dur(p.SpikeMax))
	}
	if p.PartitionEvery > 0 {
		parts = append(parts, "partitions every "+dur(p.PartitionEvery)+" up to "+dur(p.PartitionMax))
	}
	if p.CrashEvery > 0 || p.StoragePPM > 0 {
		parts = append(parts, "crashes every "+dur(p.CrashEvery)+" down up to "+dur(p.DowntimeMax)+
			" storage "+pct(p.StoragePPM)+" late writes up to "+dur(p.LateMax))
	}
	if p.OffsetMax > 0 || p.DriftMaxPPM > 0 || p.JumpEvery > 0 {
		parts = append(parts, "clocks offset up to "+dur(p.OffsetMax)+" drift "+
			strconv.FormatInt(p.DriftMaxPPM, 10)+"ppm jumps every "+dur(p.JumpEvery)+" up to "+dur(p.JumpMax))
	}
	if p.TimeoutScalePPM > 0 {
		parts = append(parts, "timeouts at "+pct(p.TimeoutScalePPM)+" of default")
	}
	if p.Grouped() {
		parts = append(parts, "groups of up to "+strconv.FormatInt(p.GroupMax, 10)+
			" inputs within "+dur(p.GroupWindow))
	}
	if p.Prune {
		parts = append(parts, "prunes settled records after "+dur(p.RetentionWindow(core.DefaultConfig()))+
			" without messages")
	}
	return strings.Join(parts, "; ")
}

// dur formats d in whole milliseconds, or microseconds below one.
func dur(d core.Duration) string {
	if d < core.Millisecond && d != 0 {
		return strconv.FormatInt(int64(d/core.Microsecond), 10) + "us"
	}
	return strconv.FormatInt(int64(d/core.Millisecond), 10) + "ms"
}

// pct formats p as a percentage with two decimals.
func pct(p PPM) string {
	const ppmPerBasisPoint = 100
	bp := int64(p) / ppmPerBasisPoint
	const bpPerPercent = 100
	frac := strconv.FormatInt(bp%bpPerPercent+bpPerPercent, 10)[1:]
	return strconv.FormatInt(bp/bpPerPercent, 10) + "." + frac + "%"
}
