package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// StreamID names one independent random stream derived from the run seed.
type StreamID uint64

// Subsystem streams. Actor streams follow at StreamActor + NodeID. Values
// select the derived seed, so renumbering changes every run.
const (
	StreamNetwork    StreamID = 1
	StreamNodeFaults StreamID = 2
	StreamStorage    StreamID = 3
	StreamClocks     StreamID = 4
	StreamWorkload   StreamID = 5
	StreamSwarm      StreamID = 6
	StreamGroup      StreamID = 7
	StreamActor      StreamID = 16
)

// Streams holds one generator per subsystem and one per node. Each is seeded
// from the run seed and its StreamID alone, so a draw added to one subsystem
// never shifts the values another subsystem sees.
type Streams struct {
	Network    Rand
	NodeFaults Rand
	Storage    Rand
	Clocks     Rand
	Workload   Rand
	Swarm      Rand
	// Group draws whether a swarm profile groups, its group parameters,
	// and each group's commit delay, so that grouping does not shift the
	// draws of any other family.
	Group  Rand
	Actors [core.MaxNodes]Rand
}

// NewStreams derives every stream from seed.
func NewStreams(seed uint64) *Streams {
	s := &Streams{}
	s.Network.Seed(StreamSeed(seed, StreamNetwork))
	s.NodeFaults.Seed(StreamSeed(seed, StreamNodeFaults))
	s.Storage.Seed(StreamSeed(seed, StreamStorage))
	s.Clocks.Seed(StreamSeed(seed, StreamClocks))
	s.Workload.Seed(StreamSeed(seed, StreamWorkload))
	s.Swarm.Seed(StreamSeed(seed, StreamSwarm))
	s.Group.Seed(StreamSeed(seed, StreamGroup))
	for i := range s.Actors {
		s.Actors[i].Seed(StreamSeed(seed, StreamActor+StreamID(i)))
	}
	return s
}

// StreamSeed derives the seed of stream id from the run seed. The run seed is
// first scrambled by SplitMix64 so that nearby seeds give unrelated keys, and
// the key plus the stream id is scrambled again. Each stream then expands its
// own seed with SplitMix64, so two streams overlap only if their seeds land
// within four SplitMix64 steps of each other.
func StreamSeed(seed uint64, id StreamID) uint64 {
	key := NewSplitMix64(seed)
	k := key.Uint64()
	mix := NewSplitMix64(k + uint64(id)*splitMixMul2)
	return mix.Uint64()
}
