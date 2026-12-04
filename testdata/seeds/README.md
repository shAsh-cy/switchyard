# Seed corpus

Seeds that the determinism test (`TestDeterminismCorpus` in
`cmd/internal/world`) runs twice each, requiring byte-identical trace bytes
and an identical state hash. Add a seed here whenever a run is worth keeping:
a seed that once exposed a bug, or one that exercises an unusual fault mix.

## Format

Every `*.txt` file in this directory is read. One seed per line:

```text
<seed> [profile] [<mutation>:<invariant>] [# comment]
```

- `seed` is a decimal `uint64`.
- `profile` is optional and names a fault profile (`swarm`, `calm`, `lossy`,
  `partitions`, `crashy`, `clocks`, `timeouts`). It defaults to `swarm`.
- `<mutation>:<invariant>`, for example `M04:I3`, makes the line a mutation
  seed: the run enables that mutation, and `TestMutationCorpus` requires that
  invariant to be the first one violated. Mutation seeds run only in builds
  with the `mutation` tag; other builds skip them.
- Everything after `#` is a comment. Blank lines and comment-only lines are
  ignored.

Lines without a mutation use no mutations, so they run in builds with and
without the `mutation` tag.

`mutations.txt` holds the example seed of every mutation from
`docs/MUTATIONS.md`. `TestMutationCorpusHasTableExamples` checks that it
matches `web/src/gen/mutations.json`, so update both together after
`make mutation-table`.

`regressions.txt` holds seeds that once exposed a gap in the simulator or a
bug, with the reason in its comments.

## Golden results

`golden.txt` is not a corpus file (`ReadCorpus` skips it). Each line pins
one run: seed, profile, mutation (`-` for none), event count, SHA-256 of the
trace file, and state hash. `TestGolden` in `cmd/internal/world` reruns each
line (mutation lines only with `-tags mutation`) and requires the same
results. After a change that is meant to alter what seeds do, regenerate it
with

```sh
go test -tags mutation ./cmd/internal/world -run TestGolden -update
```

and say in the commit message why the results changed.
