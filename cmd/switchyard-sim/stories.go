package main

import (
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// story is one focused story of the web recorder: a protocol path and the
// small worlds searched for the shortest run that shows it.
type story struct {
	name     string
	summary  string
	profiles []string
	mutation string
	expect   string // invariant a mutation story's run must violate
	detect   func(f *traceFacts) (core.TxnID, bool)
}

// stories are searched in this order; testdata/seeds/stories.txt lists them
// in the same order. The names are the recorder's fixture names
// (scripts/record-fixtures.sh writes web/src/fixtures/<name>.bin).
var stories = []story{
	{name: "clean", summary: "a payment between two banks that completes without any fault",
		profiles: []string{"calm"}, detect: detectClean},
	{name: "timeout", summary: "Credit lost, credit deadline, cancel, void, REVERSED",
		profiles: []string{"swarm", "lossy", "partitions", "timeouts"}, detect: detectLostCredit},
	{name: "bug", summary: "M05 (cancel without tombstone): the smallest run in which money is created",
		profiles: []string{"swarm", "timeouts"}, mutation: "M05", expect: "I3", detect: detectMoneyCreated},
	{name: "already-credited", summary: "credit applied but its result lost, cancel answered ALREADY_CREDITED, COMPLETED",
		profiles: []string{"swarm", "lossy", "partitions", "timeouts"}, detect: detectAlreadyCredited},
	{name: "recovery", summary: "switch crashes after a commit and before the send; recovery re-sends from the outbox",
		profiles: []string{"crashy", "swarm"}, detect: detectRecoveredSend},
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

// storySizes are the workload sizes searched, smallest first. Every run has
// two banks and one genesis account per bank.
var storySizes = []struct {
	payments   int
	faultPhase time.Duration
}{
	{1, time.Second}, {2, time.Second}, {3, time.Second}, {5, 2 * time.Second}, {8, 2 * time.Second},
}

const (
	storyAccounts = 1
	storyBanks    = 2
	// defaultStorySeeds is the number of seeds tried per profile and size.
	defaultStorySeeds = 400
)

// storyJob is one run of the search.
type storyJob struct {
	story, profile, size int
	seed                 uint64
}

// storyFind is the shortest run found for a story.
type storyFind struct {
	Story      string `json:"story"`
	Summary    string `json:"summary"`
	Seed       uint64 `json:"seed"`
	Profile    string `json:"profile"`
	Mutation   string `json:"mutation,omitempty"`
	Expect     string `json:"expect,omitempty"`
	Payments   int    `json:"payments"`
	Accounts   int    `json:"accounts"`
	Banks      int    `json:"banks"`
	FaultPhase string `json:"faultPhase"`
	Txn        uint64 `json:"txn"`
	Events     uint64 `json:"events"`
	Found      bool   `json:"found"`
	// Line is the testdata/seeds/stories.txt line for this run.
	Line string `json:"line"`
	// order breaks ties between runs of equal length deterministically.
	order int
}

func (s *storyFind) better(o *storyFind) bool {
	return !s.Found || o.Events < s.Events || (o.Events == s.Events && o.order < s.order)
}

type storiesSummary struct {
	Seeds   int         `json:"seedsPerProfileAndSize"`
	Stories []storyFind `json:"stories"`
}

func (s *storiesSummary) violated() bool { return false }

func (s *storiesSummary) print(w *textWriter) {
	for i := range s.Stories {
		f := &s.Stories[i]
		if !f.Found {
			w.printf("# %s: not found in %d seeds per profile and size\n", f.Story, s.Seeds)
			continue
		}
		w.printf("%s\n", f.Line)
	}
}

func cmdStories(args []string, e *env) int {
	fs := newFlagSet("stories", "Search small worlds for the shortest run that shows each focused story of the web\n"+
		"recorder, detected from the recorded trace, and print testdata/seeds/stories.txt lines.\n"+
		"The result does not depend on --workers. The caught-bug story needs -tags mutation.", e)
	seeds := fs.Int("seeds", defaultStorySeeds, "seeds tried per story, profile, and workload size")
	workers := fs.Int("workers", runtime.NumCPU(), "number of parallel workers")
	var format outputFormat
	registerJSON(fs, &format)
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	if *seeds < 1 || *workers < 1 {
		return fail(e, "stories", fmt.Errorf("%w: --seeds and --workers must be at least 1", errUsage))
	}
	found, err := searchStories(*seeds, *workers)
	if err != nil {
		return fail(e, "stories", err)
	}
	return finish(e, "stories", format, &storiesSummary{Seeds: *seeds, Stories: found})
}

// storyJobs lists every run of the search, in a fixed order.
func storyJobs(seeds int) []storyJob {
	var jobs []storyJob
	for si, st := range stories {
		if st.mutation != "" && !mutation.Enabled {
			continue
		}
		for pi := range st.profiles {
			for zi := range storySizes {
				for seed := 1; seed <= seeds; seed++ {
					jobs = append(jobs, storyJob{story: si, profile: pi, size: zi, seed: uint64(seed)})
				}
			}
		}
	}
	return jobs
}

// storyBest keeps the shortest match per story. Ties go to the earlier job,
// so the result does not depend on the order in which workers finish.
type storyBest struct {
	mu   sync.Mutex
	best []storyFind
	err  error
}

func (b *storyBest) add(i int, f storyFind, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err != nil && b.err == nil {
		b.err = err
	}
	if !f.Found {
		return
	}
	f.order = i
	for k := range b.best {
		if b.best[k].Story == f.Story && b.best[k].better(&f) {
			b.best[k] = f
		}
	}
}

// searchStories runs every job and keeps the shortest match per story.
func searchStories(seeds, workers int) ([]storyFind, error) {
	jobs := storyJobs(seeds)
	b := &storyBest{best: make([]storyFind, len(stories))}
	for i, st := range stories {
		b.best[i] = storyFind{Story: st.name, Summary: st.summary}
	}
	next := make(chan int)
	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			for i := range next {
				f, err := runStory(jobs[i])
				b.add(i, f, err)
			}
		})
	}
	for i := range jobs {
		next <- i
	}
	close(next)
	wg.Wait()
	return b.best, b.err
}

// storyOptions returns the world of job j.
func storyOptions(j storyJob) (world.Options, error) {
	st := &stories[j.story]
	set, err := world.ParseMutations(st.mutation)
	if err != nil {
		return world.Options{}, err
	}
	z := storySizes[j.size]
	o := world.Options{
		Seed: j.seed, Profile: st.profiles[j.profile], Mutations: set, Mode: sim.ModeRecord,
		FaultPhase: core.Duration(z.faultPhase.Nanoseconds()),
	}
	o.SetSize(world.Size{Payments: z.payments, AccountsPerBank: storyAccounts, Banks: storyBanks})
	return o, nil
}

// runStory records job j and runs its story's detector on the trace.
func runStory(j storyJob) (storyFind, error) {
	st := &stories[j.story]
	o, err := storyOptions(j)
	if err != nil {
		return storyFind{}, err
	}
	out, err := world.Run(o)
	if err != nil {
		return storyFind{}, err
	}
	if st.mutation == "" && out.Result.Violation != nil {
		return storyFind{}, fmt.Errorf("story %s: %s violates %s", st.name, repro(o), out.Result.Violation.Invariant)
	}
	events, err := decodeAll(out.Trace)
	if err != nil {
		return storyFind{}, err
	}
	txn, ok := st.detect(newTraceFacts(events))
	if !ok {
		return storyFind{}, nil
	}
	z := storySizes[j.size]
	f := storyFind{
		Story: st.name, Summary: st.summary, Seed: j.seed, Profile: o.Profile, Mutation: st.mutation, Expect: st.expect,
		Payments: z.payments, Accounts: storyAccounts, Banks: storyBanks, FaultPhase: z.faultPhase.String(),
		Txn: uint64(txn), Events: out.Result.Events, Found: true,
	}
	f.Line = storyLine(&f)
	return f, nil
}

// storyLine formats f as a seed corpus line (testdata/seeds/README.md).
func storyLine(f *storyFind) string {
	parts := []string{strconv.FormatUint(f.Seed, 10), f.Profile}
	if f.Mutation != "" {
		parts = append(parts, f.Mutation+":"+f.Expect)
	}
	parts = append(parts,
		"payments="+strconv.Itoa(f.Payments), "accounts="+strconv.Itoa(f.Accounts), "banks="+strconv.Itoa(f.Banks),
		"fault-phase="+f.FaultPhase, "story="+f.Story, "txn="+strconv.FormatUint(f.Txn, 10),
		"#", strconv.FormatUint(f.Events, 10), "events:", f.Summary)
	return strings.Join(parts, " ")
}

// decodeAll decodes every event of a trace file.
func decodeAll(file []byte) ([]core.Event, error) {
	d, err := trace.NewDecoder(file)
	if err != nil {
		return nil, fmt.Errorf("decode trace: %w", err)
	}
	events := make([]core.Event, 0, d.Len())
	for e := range d.All() {
		events = append(events, *e)
	}
	return events, nil
}
