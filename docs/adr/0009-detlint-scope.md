# 0009 Determinism rules apply to non-test files

Status: accepted

Decision: `tools/detlint` and the depguard import allowlist check the
non-test files of `internal/core/**`, `internal/sim/**`, and
`internal/groupcommit/**` (added by ADR 0018: the simulator runs it, so it
is held to the simulator's rules). `tools/detlint`
also checks `internal/invariant/**` and `internal/trace/**`, which consume
the simulator's events and produce the trace and state hash, and it runs
with and without the `mutation` build tag. Test files may use
`testing`, `rapid`, `math/big`, and other packages.

Why: tests run outside the simulation and do not affect traces. Forbidding
`testing` itself is not possible, and property tests need their own
randomness. The determinism of what tests exercise is still checked by the
determinism test, which compares trace bytes and state hashes across runs.
