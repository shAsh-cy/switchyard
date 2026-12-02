# Switchyard build entry points. See CONTRIBUTING.md for what each gate means.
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
DET_PKGS    := ./internal/core/... ./internal/sim/...
SMOKE_SECS  ?= 60
SEED        ?= 1

.PHONY: tools check-fast check full fmt-check vet build lint detlint test determinism \
        smoke web-check web-install pg-test pg-parity wasm wasm-parity e2e mutation-table \
        mutation-table-reduced bench security dev sim gen

tools: ## install pinned Go tools into the shared cache
	GOBIN=$(TOOLS_BIN) $(GO) install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_VERSION)
	GOBIN=$(TOOLS_BIN) $(GO) install golang.org/x/vuln/cmd/govulncheck@$(GOVULN_VERSION)
	GOBIN=$(TOOLS_BIN) $(GO) install github.com/zricethezav/gitleaks/v8@$(GITLEAKS_VERSION)

# ---- gates ---------------------------------------------------------------

check-fast: fmt-check vet build ## format, vet, build (< 60 s)

check: check-fast lint detlint test determinism smoke web-check ## the merge gate

full: check pg-test pg-parity wasm-parity e2e mutation-table-reduced bench security ## the main-branch gate

# ---- Go ------------------------------------------------------------------

fmt-check:
	@out=$$(git ls-files -co --exclude-standard -- '*.go' ':!:web/**' | xargs -r gofmt -l); \
	if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

vet:
	$(GO) vet ./...
	$(GO) vet -tags mutation ./...

build:
	$(GO) build ./...
	$(GO) build -tags mutation ./...

lint:
	$(GOLANGCI) run ./...
	$(GOLANGCI) run --build-tags mutation ./...

detlint:
	$(GO) run ./tools/detlint/cmd/detlint -test=false $(DET_PKGS)

test:
	$(GO) test -count=1 ./...
	$(GO) test -count=1 -tags mutation ./...

determinism:
	$(GO) test -count=1 -tags mutation -run 'Determinism' ./cmd/... ./internal/sim/...

smoke:
	$(GO) run -tags mutation ./cmd/switchyard-sim search --duration $(SMOKE_SECS)s --start 1

sim: ## run one seed: make sim SEED=42
	$(GO) run -tags mutation ./cmd/switchyard-sim run --seed $(SEED)

bench: ## regenerate docs/BENCHMARKS.md
	./scripts/bench.sh

mutation-table: ## full measurement, regenerates docs/MUTATIONS.md and web/src/gen/mutations.json
	$(GO) run -tags mutation ./cmd/switchyard-sim mutation-table --searches 20 --max-seeds 200000 --timeout 60s \
		--markdown docs/MUTATIONS.md --json web/src/gen/mutations.json

mutation-table-reduced:
	$(GO) run -tags mutation ./cmd/switchyard-sim mutation-table --searches 5 --max-seeds 200000 --timeout 20s \
		--markdown $${TMPDIR:-/tmp}/switchyard-mutations.md --json $${TMPDIR:-/tmp}/switchyard-mutations.json

gen: ## regenerate TypeScript constants and API types
	$(GO) run ./tools/gents -out web/src/gen/constants.ts
	cd web && $(NPM) run gen:api

# ---- PostgreSQL (Docker, local binaries, or SWITCHYARD_TEST_DATABASE_URL) --

pg-test:
ifeq ($(HAVE_PG),yes)
	./scripts/with-postgres.sh $(GO) test -count=1 -tags pg ./internal/pgstore/... ./internal/runtime/... ./internal/api/...
else
	@echo "SKIP pg-test: no PostgreSQL (run scripts/install-local-postgres.sh or install Docker)"
endif

pg-parity:
ifeq ($(HAVE_PG),yes)
	./scripts/with-postgres.sh $(GO) test -count=1 -tags 'pg mutation' -run 'Parity' ./internal/pgstore/...
else
	@echo "SKIP pg-parity: no PostgreSQL (run scripts/install-local-postgres.sh or install Docker)"
endif

# ---- WASM and web ----------------------------------------------------------

wasm:
	./scripts/build-wasm.sh

wasm-parity: wasm
	$(GO) test -count=1 -tags mutation -run 'WasmParity' ./cmd/switchyard-wasm/...

web-install:
	cd web && $(NPM) ci --no-audit

web-check:
	cd web && $(NPM) run typecheck && $(NPM) run lint && $(NPM) test && $(NPM) run build && $(NPM) run size

e2e: wasm
	cd web && $(NPM) run e2e

# ---- security --------------------------------------------------------------

security:
	$(GOVULN) ./...
	cd web && $(NPM) audit --audit-level=high
	$(GITLEAKS) git --no-banner --redact .

# ---- local development -----------------------------------------------------

dev: ## web app and server with live reload
	./scripts/dev.sh
