# Seed corpus

Seeds that the determinism test (`TestDeterminismCorpus` in
`cmd/internal/world`) runs twice each, requiring byte-identical trace bytes
and an identical state hash. Add a seed here whenever a run is worth keeping:
a seed that once exposed a bug, or one that exercises an unusual fault mix.

## Format

Every `*.txt` file in this directory is read. One seed per line:

```text
<seed> [profile] [# comment]
```

- `seed` is a decimal `uint64`.
- `profile` is optional and names a fault profile (`swarm`, `calm`, `lossy`,
  `partitions`, `crashy`, `clocks`). It defaults to `swarm`.
- Everything after `#` is a comment. Blank lines and comment-only lines are
  ignored.

Runs use no mutations, so the corpus works in builds with and without the
`mutation` tag.
