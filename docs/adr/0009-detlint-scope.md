# 0009 Determinism rules apply to non-test files

Status: accepted

Decision: `tools/detlint` and the depguard import allowlist check the
non-test files of `internal/core/**` and `internal/sim/**`. Test files may use
`testing`, `rapid`, `math/big`, and other packages.

Why: tests run outside the simulation and do not affect traces. Forbidding
`testing` itself is not possible, and property tests need their own
randomness. The determinism of what tests exercise is still checked by the
determinism test, which compares trace bytes and state hashes across runs.
