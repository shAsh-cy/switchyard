package main

import (
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/tools/mutdiff"
)

// Search i of every mutation starts at 1 + i*searchStride. The stride is
// larger than any --max-seeds, so the searches of one mutation cover
// disjoint seed ranges, and maxSearches keeps every seed below 2^53 so that
// it survives JSON numbers in JavaScript.
const (
	searchStride = 1_000_000_007
	maxSearches  = 1000
)

func searchStart(i int) uint64 { return 1 + uint64(i)*searchStride }

// searchRecord is the outcome of one search.
type searchRecord struct {
	index    int
	start    uint64
	detected bool
	// seeds is the number of seeds run, including the detecting one.
	seeds     uint64
	wall      time.Duration
	seed      uint64
	violation core.Violation
	events    uint64 // events of the detecting run
	// aborted counts seeds that ended with a simulator error instead of a
	// result, such as the event limit.
	aborted uint64
}

// searchJob is one search of one mutation.
type searchJob struct {
	id    mutation.ID
	index int
}

// runOneSearch runs consecutive seeds from the job's start until the first
// violation, maxSeeds seeds, or the timeout. The timeout is checked between
// seeds, so a seed that started before it runs to completion.
func runOneSearch(job searchJob, f *tableFlags) (searchRecord, error) {
	set, err := mutation.New(job.id)
	if err != nil {
		return searchRecord{}, err
	}
	rec := searchRecord{index: job.index, start: searchStart(job.index)}
	began := time.Now()
	deadline := began.Add(f.timeout)
	for k := uint64(0); k < f.maxSeeds; k++ {
		if k > 0 && time.Now().After(deadline) {
			break
		}
		opts := world.Options{Seed: rec.start + k, Mutations: set}
		out, err := world.Run(opts)
		rec.seeds++
		v := out.Result.Violation
		if err != nil && v == nil {
			rec.aborted++
			continue
		}
		if v != nil {
			rec.detected, rec.seed, rec.violation, rec.events = true, opts.Seed, *v, out.Result.Events
			break
		}
	}
	rec.wall = time.Since(began)
	return rec, nil
}

// measureAll runs every search of every mutation on f.workers share-nothing
// workers and summarises each mutation.
func measureAll(f *tableFlags, hooks []mutdiff.Hook, progress *textWriter) ([]mutationRow, error) {
	records, err := runSearches(f, progress)
	if err != nil {
		return nil, err
	}
	rows := make([]mutationRow, 0, len(hooks))
	for _, h := range hooks {
		row, err := summarise(h, records[h.ID])
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

// runSearches returns the records of every search, indexed by mutation and
// search. Jobs are interleaved across mutations so that slow searches of
// one mutation spread over the workers.
func runSearches(f *tableFlags, progress *textWriter) ([][]searchRecord, error) {
	ids := mutation.All()
	jobs := make([]searchJob, 0, len(ids)*f.searches)
	records := make([][]searchRecord, mutation.Count+1)
	for _, id := range ids {
		records[id] = make([]searchRecord, f.searches)
	}
	for i := range f.searches {
		for _, id := range ids {
			jobs = append(jobs, searchJob{id: id, index: i})
		}
	}
	var next atomic.Int64
	var mu sync.Mutex
	var firstErr error
	var wg sync.WaitGroup
	for range f.workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := int(next.Add(1) - 1); j < len(jobs); j = int(next.Add(1) - 1) {
				rec, err := runOneSearch(jobs[j], f)
				mu.Lock()
				if err != nil && firstErr == nil {
					firstErr = err
				}
				records[jobs[j].id][jobs[j].index] = rec
				reportProgress(progress, jobs[j].id, &rec, f.searches)
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return records, firstErr
}

func reportProgress(w *textWriter, id mutation.ID, r *searchRecord, searches int) {
	if !r.detected {
		w.printf("%s search %d/%d from %d: not detected in %d seeds, %s\n",
			id.Name(), r.index+1, searches, r.start, r.seeds, r.wall.Round(time.Millisecond))
		return
	}
	w.printf("%s search %d/%d from %d: %s at seed %d after %d seeds, %s\n",
		id.Name(), r.index+1, searches, r.start, invariantCode(r.violation.Invariant), r.seed, r.seeds, r.wall.Round(time.Millisecond))
}

// mutationRow is the measured summary of one mutation.
type mutationRow struct {
	hook     mutdiff.Hook
	info     mutationInfo
	records  []searchRecord
	detected int
	// medianSeeds and medianWall are over the detecting searches; nil when
	// none detected.
	medianSeeds *uint64
	medianWall  *time.Duration
	fired       map[string]int
	aborted     uint64
	example     *violationReport
}

// summarise computes the row of one mutation and confirms its example seed
// by a record-mode rerun.
func summarise(h mutdiff.Hook, recs []searchRecord) (mutationRow, error) {
	row := mutationRow{hook: h, info: catalogue[h.ID], records: recs, fired: map[string]int{}}
	var seeds []uint64
	var walls []time.Duration
	var best *searchRecord
	for i := range recs {
		r := &recs[i]
		row.aborted += r.aborted
		if !r.detected {
			continue
		}
		row.detected++
		row.fired[invariantCode(r.violation.Invariant)]++
		seeds = append(seeds, r.seeds)
		walls = append(walls, r.wall)
		if best == nil || r.events < best.events {
			best = r
		}
	}
	if best == nil {
		return row, nil
	}
	ms, mw := lowerMedian(seeds), lowerMedian(walls)
	row.medianSeeds, row.medianWall = &ms, &mw
	set, err := mutation.New(h.ID)
	if err != nil {
		return row, err
	}
	opts := world.Options{Seed: best.seed, Mutations: set}
	row.example = investigate(opts, &best.violation, nil)
	if !row.example.Confirmed {
		return row, fmt.Errorf("%s: seed %d: %s", h.ID.Name(), best.seed, row.example.Note)
	}
	return row, nil
}

// lowerMedian returns the middle value, or the lower of the two middle
// values for an even count. vs must not be empty.
func lowerMedian[T uint64 | time.Duration](vs []T) T {
	s := slices.Clone(vs)
	slices.Sort(s)
	return s[(len(s)-1)/2]
}

// invariantCode returns the short name of an invariant, such as "I3".
func invariantCode(id core.InvariantID) string { return fmt.Sprintf("I%d", id) }
