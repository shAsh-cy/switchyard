# 0008 Shared composition lives in cmd/internal

Status: accepted

Context: the CLI, the WASM build, and tests all assemble the same world
(actors, simulator, checkers, recorder). CONTRIBUTING.md says composition
happens only in `cmd/`, and also forbids duplication.

Decision: the shared assembly code lives in `cmd/internal/world`, which only
the binaries under `cmd/` can import. Library packages under `internal/`
still never compose concrete implementations.
