package main

import (
	"slices"
	"strconv"
	"strings"
	"time"
)

// Server-Timing entries that are not durations of a stage.
const (
	timingCommits    = "commits"
	timingCommitEach = "commit-each"
)

// stageSamples collects the Server-Timing breakdowns of completed
// payments: one duration per stage and payment, the number of durable
// actor commits per payment, and the duration of each such commit.
type stageSamples struct {
	// order lists stage names in the order the server first reported them.
	order   []string
	stages  map[string][]time.Duration
	commits []int
	each    []time.Duration
}

func newStageSamples() stageSamples {
	return stageSamples{stages: map[string][]time.Duration{}}
}

// add parses one Server-Timing header, for example
// `auth;dur=0.120, commits;desc=9, commit-each;desc="4.1 4.0"`.
// Entries it cannot parse are skipped.
func (s *stageSamples) add(header string) {
	for _, entry := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(entry), ";")
		key, value, _ := strings.Cut(params, "=")
		s.addEntry(name, key, strings.Trim(value, `"`))
	}
}

// addEntry adds one Server-Timing entry: name with parameter key=value.
func (s *stageSamples) addEntry(name, key, value string) {
	switch {
	case name == "":
	case name == timingCommits && key == "desc":
		if n, err := strconv.Atoi(value); err == nil {
			s.commits = append(s.commits, n)
		}
	case name == timingCommitEach && key == "desc":
		for _, f := range strings.Fields(value) {
			if d, ok := parseMillis(f); ok {
				s.each = append(s.each, d)
			}
		}
	case key == "dur":
		if d, ok := parseMillis(value); ok {
			s.addStage(name, d)
		}
	}
}

func (s *stageSamples) addStage(name string, d time.Duration) {
	if _, ok := s.stages[name]; !ok {
		s.order = append(s.order, name)
	}
	s.stages[name] = append(s.stages[name], d)
}

// merge appends o's samples to s.
func (s *stageSamples) merge(o *stageSamples) {
	for _, name := range o.order {
		for _, d := range o.stages[name] {
			s.addStage(name, d)
		}
	}
	s.commits = append(s.commits, o.commits...)
	s.each = append(s.each, o.each...)
}

// sorted returns the samples of stage name in ascending order.
func (s *stageSamples) sorted(name string) []time.Duration {
	v := slices.Clone(s.stages[name])
	slices.Sort(v)
	return v
}

// sortedEach returns every commit duration in ascending order.
func (s *stageSamples) sortedEach() []time.Duration {
	v := slices.Clone(s.each)
	slices.Sort(v)
	return v
}

// medianCommits is the median number of durable actor commits per payment,
// or 0 if none was reported.
func (s *stageSamples) medianCommits() int {
	if len(s.commits) == 0 {
		return 0
	}
	v := slices.Clone(s.commits)
	slices.Sort(v)
	return v[(len(v)-1)/2]
}

func parseMillis(v string) (time.Duration, bool) {
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f < 0 {
		return 0, false
	}
	return time.Duration(f * float64(time.Millisecond)), true
}
