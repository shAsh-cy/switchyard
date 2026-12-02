# 0002 Go dependencies

Status: accepted

The standard library covers almost everything. Third-party modules, pinned in
`go.mod`:

| Module | Version | Why |
|---|---|---|
| github.com/jackc/pgx/v5 | v5.13.0 | PostgreSQL driver with batching (one round trip per group commit), prepared statements, and a pool. `database/sql` cannot pipeline a batch. |
| pgregory.net/rapid | v1.3.0 | Property-based tests with shrinking for the ledger and state machines. Tests only. |
| golang.org/x/tools | v0.53.0 | `go/analysis` framework for `tools/detlint`. |
| github.com/getkin/kin-openapi | v0.153.0 | Validates `api/openapi.yaml` and validates real responses against it in the contract test. Tests only. |

Tools are installed at pinned versions into `~/.cache/switchyard/bin` by
`make tools`: golangci-lint v2.15.0, govulncheck v1.10.0, gitleaks v8.30.1.
They are not module dependencies, so their own dependency graphs cannot
affect the build. Rejected: the `tool` directive in `go.mod`, which would
merge golangci-lint's large dependency graph into the main module.
