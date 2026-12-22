# Switchyard build entry points. See CONTRIBUTING.md for what each gate means.
# `make help` lists the targets.
SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := check-fast

GO        ?= go
NPM       ?= npm
# Pinned tools live in a cache shared by every worktree.
TOOLS_BIN := $(HOME)/.cache/switchyard/bin
GOLANGCI  := $(TOOLS_BIN)/golangci-lint
GOVULN    := $(TOOLS_BIN)/govulncheck
GITLEAKS  := $(TOOLS_BIN)/gitleaks
GOLANGCI_VERSION := v2.15.0
GOVULN_VERSION   := v1.10.0
GITLEAKS_VERSION := v8.30.1

HAVE_DOCKER := $(shell command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && echo yes)
HAVE_LOCALPG := $(shell test -x $(HOME)/.cache/switchyard/pg/usr/lib/postgresql/16/bin/postgres && echo yes)
HAVE_PG := $(if $(or $(HAVE_DOCKER),$(HAVE_LOCALPG),$(SWITCHYARD_TEST_DATABASE_URL)),yes,)
# Set REQUIRE_PG=1 (CI does) to fail instead of skipping when PostgreSQL is absent.
REQUIRE_PG  ?=
DET_PKGS    := ./internal/core/... ./internal/sim/... ./internal/invariant/... ./internal/trace/... \
               ./internal/groupcommit/...
SMOKE_SECS  ?= 60
SOAK_SECS   ?= 3600
SEED        ?= 1
# Minimum Go statement coverage of internal/ in percent (make coverage).
GO_COVERAGE_MIN := 80

.PHONY: help tools check-fast check full fmt-check vet build lint detlint test determinism \
        smoke soak web-check web-install pg-test pg-parity wasm wasm-parity wasm-node-test e2e e2e-budgets \
        mutation-table mutation-table-reduced bench security dev sim gen gen-check hooks \
        coverage lighthouse

help: ## list targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z][a-z0-9-]*:.*## / {printf "  %-24s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

tools: ## install pinned Go tools into the shared cache
	GOBIN=$(TOOLS_BIN) $(GO) install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_VERSION)
	GOBIN=$(TOOLS_BIN) $(GO) install golang.org/x/vuln/cmd/govulncheck@$(GOVULN_VERSION)
	GOBIN=$(TOOLS_BIN) $(GO) install github.com/zricethezav/gitleaks/v8@$(GITLEAKS_VERSION)

# ---- gates ---------------------------------------------------------------

check-fast: fmt-check vet build ## format, vet, build (< 60 s)

check: check-fast lint detlint gen-check test determinism smoke web-check ## the merge gate

full: check pg-test pg-parity wasm-parity e2e mutation-table-reduced bench security coverage ## the main-branch gate

# ---- Go ------------------------------------------------------------------

fmt-check: ## gofmt the Go sources
	@out=$$(git ls-files -co --exclude-standard -- '*.go' ':!:web/**' | xargs -r gofmt -l); \
	if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

vet: ## go vet, with and without the mutation tag
	$(GO) vet ./...
	$(GO) vet -tags mutation ./...

build: ## build everything, with and without the mutation tag
	$(GO) build ./...
	$(GO) build -tags mutation ./...

lint: ## golangci-lint (pinned), with and without the mutation tag
	$(GOLANGCI) run ./...
	$(GOLANGCI) run --build-tags mutation ./...

detlint: ## determinism analyzer on core, sim, invariant, trace, and groupcommit, with and without the mutation tag
	$(GO) run ./tools/detlint/cmd/detlint -test=false $(DET_PKGS)
	GOFLAGS=-tags=mutation $(GO) run ./tools/detlint/cmd/detlint -test=false $(DET_PKGS)

test: ## all Go tests, with and without the mutation tag
	$(GO) test -count=1 ./...
	$(GO) test -count=1 -tags mutation ./...

determinism: ## byte-identical traces and state hashes across runs, with and without the mutation tag
	$(GO) test -count=1 -run 'Determinism' ./cmd/... ./internal/sim/...
	$(GO) test -count=1 -tags mutation -run 'Determinism' ./cmd/... ./internal/sim/...

smoke: ## short simulator search on the production build that must find no violation
	$(GO) run ./cmd/switchyard-sim search --duration $(SMOKE_SECS)s --start 1

soak: ## long search that keeps a failing seed and its trace: make soak SOAK_SECS=3600
	./scripts/soak.sh $(SOAK_SECS)

sim: ## run one seed: make sim SEED=42
	$(GO) run -tags mutation ./cmd/switchyard-sim run --seed $(SEED)

bench: ## regenerate docs/BENCHMARKS.md
	./scripts/bench.sh

mutation-table: ## full measurement, regenerates docs/MUTATIONS.md and web/src/gen/mutations.json
	$(GO) run -tags mutation ./cmd/switchyard-sim mutation-table --searches 20 --max-seeds 200000 --timeout 60s --min-detected 1 \
		--markdown docs/MUTATIONS.md --json web/src/gen/mutations.json

mutation-table-reduced: ## reduced mutation table, written under $TMPDIR
	$(GO) run -tags mutation ./cmd/switchyard-sim mutation-table --searches 5 --max-seeds 200000 --timeout 20s --min-detected 1 \
		--markdown $${TMPDIR:-/tmp}/switchyard-mutations.md --json $${TMPDIR:-/tmp}/switchyard-mutations.json

gen: ## regenerate TypeScript constants and API types
	$(GO) run ./tools/gents -out web/src/gen/constants.ts
	cd web && $(NPM) run gen:api

gen-check: ## fail if a generated TypeScript file is stale
	$(GO) test -count=1 -run 'TestGeneratedFileIsCurrent' ./tools/gents
	./scripts/check-api-types.sh

# ---- PostgreSQL (Docker, local binaries, or SWITCHYARD_TEST_DATABASE_URL) --

pg-test: ## PostgreSQL conformance and integration tests
ifeq ($(HAVE_PG),yes)
	./scripts/with-postgres.sh $(GO) test -count=1 -tags pg ./internal/pgstore/... ./internal/runtime/... ./internal/api/... ./cmd/switchyard-server/...
else
	@echo "SKIP pg-test: no PostgreSQL (run scripts/install-local-postgres.sh or install Docker)"
	@if [ -n "$(REQUIRE_PG)" ]; then echo "pg-test: REQUIRE_PG is set"; exit 1; fi
endif

pg-parity: ## the seed corpus gives identical traces on the WAL store and pgstore
ifeq ($(HAVE_PG),yes)
	./scripts/with-postgres.sh $(GO) test -count=1 -timeout 90m -tags 'pg mutation' -run 'Parity' ./cmd/internal/world/...
else
	@echo "SKIP pg-parity: no PostgreSQL (run scripts/install-local-postgres.sh or install Docker)"
	@if [ -n "$(REQUIRE_PG)" ]; then echo "pg-parity: REQUIRE_PG is set"; exit 1; fi
endif

# ---- WASM and web ----------------------------------------------------------

wasm: ## build web/public/sim.wasm and copy wasm_exec.js
	./scripts/build-wasm.sh

wasm-parity: wasm ## native and WASM runs produce identical traces
	$(GO) test -count=1 -tags mutation -run 'WasmParity' ./cmd/switchyard-wasm/...

wasm-node-test: ## determinism tests compiled to js/wasm and run under Node
	./scripts/wasm-node.sh $(GO) test -count=1 -tags mutation -run 'Determinism' ./internal/sim/... ./cmd/internal/world/...

web-install: ## install web dependencies from the lockfile
	cd web && $(NPM) ci --no-audit

web-check: ## web typecheck, lint, tests, build, size budgets
	cd web && $(NPM) run typecheck && $(NPM) run lint && $(NPM) test && $(NPM) run build && $(NPM) run size

# Chromium system libraries unpacked without root on machines that lack them
# (see docs/STATUS.md); used only if the directory exists.
PW_SYSLIBS := $(wildcard $(HOME)/.cache/ms-playwright/syslibs/root/usr/lib/x86_64-linux-gnu)

e2e: wasm ## Playwright end-to-end tests (time budgets logged, not asserted)
	cd web && LD_LIBRARY_PATH="$(PW_SYSLIBS):$${LD_LIBRARY_PATH:-}" $(NPM) run e2e

e2e-budgets: wasm ## browser time budgets (frame times, first frame), the @budget tests; needs a quiet machine
	cd web && E2E_BUDGETS=1 LD_LIBRARY_PATH="$(PW_SYSLIBS):$${LD_LIBRARY_PATH:-}" $(NPM) run e2e -- --grep @budget

# ---- quality gates -------------------------------------------------------

coverage: ## Go and web engine coverage, Go and TypeScript duplication; summary in coverage/summary.json
	HAVE_PG=$(HAVE_PG) REQUIRE_PG=$(REQUIRE_PG) GO=$(GO) NPM=$(NPM) GO_MIN=$(GO_COVERAGE_MIN) ./scripts/coverage.sh

lighthouse: wasm ## Lighthouse on the production build; report in web/lighthouse/report.json
	LD_LIBRARY_PATH="$(PW_SYSLIBS):$${LD_LIBRARY_PATH:-}" NPM=$(NPM) ./scripts/lighthouse.sh

# ---- security --------------------------------------------------------------

security: ## govulncheck, npm audit, gitleaks
	$(GOVULN) ./...
	cd web && $(NPM) audit --audit-level=high
	cd web && $(NPM) audit --omit=dev
	$(GITLEAKS) git --no-banner --redact .

# ---- local development -----------------------------------------------------

hooks: ## install the commit-msg hook into .git/hooks
	install -m 0755 scripts/hooks/commit-msg "$$(git rev-parse --git-path hooks)/commit-msg"

dev: ## sandbox server and Vite dev server, stopped together
	./scripts/dev.sh
