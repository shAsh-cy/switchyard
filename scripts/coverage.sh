#!/usr/bin/env bash
# Coverage and duplication gates (make coverage). docs/QUALITY.md explains
# what is measured and why.
#
#   Go     statement coverage of internal/, merged over the default build,
#          the mutation build, and the pg build with PostgreSQL; total >= GO_MIN.
#   Web    line coverage of web/src/engine by the vitest suite; thresholds in
#          web/vite.config.ts.
#   Dup    duplicated lines in Go and in TypeScript, tests included and
#          generated files excluded, measured separately by jscpd;
#          thresholds in tools/jscpd/*.json.
#
# Every part runs even when an earlier one fails. Output goes to coverage/
# (git-ignored): coverage/summary.json is the machine-readable result.
#
# Environment: GO, NPM, GO_MIN (default 80), HAVE_PG=yes to include the pg
# build (the Makefile sets it), REQUIRE_PG=1 to fail when PostgreSQL is absent.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
NPM="${NPM:-npm}"
GO_MIN="${GO_MIN:-80}"
module="$("${GO}" list -m)"
out="${root}/coverage"
jscpd="${root}/web/node_modules/.bin/jscpd"

case "${out}" in */coverage) rm -rf -- "${out}" ;; esac
mkdir -p "${out}/go"

declare -A status
profiles=()

step() { printf '\n== %s\n' "$1"; }

# go_test NAME ARGS...: one instrumented go test run, logged to
# coverage/go/NAME.log, profile in coverage/go/NAME.out.
go_test() {
  local name="$1"
  shift
  if ! "$@" -count=1 -coverpkg=./internal/... -coverprofile="${out}/go/${name}.out" >"${out}/go/${name}.log" 2>&1; then
    grep -E '^(--- FAIL|FAIL|panic)' "${out}/go/${name}.log" >&2 || tail -n 40 "${out}/go/${name}.log" >&2
    echo "coverage: tests failed in the ${name} build; log in coverage/go/${name}.log" >&2
    return 1
  fi
  profiles+=("${out}/go/${name}.out")
}

go_coverage() {
  profiles=()
  step "Go: default build"
  go_test default "${GO}" test ./... || return 1
  step "Go: mutation build"
  go_test mutation "${GO}" test -tags mutation ./... || return 1
  if [[ "${HAVE_PG:-}" == yes ]]; then
    step "Go: pg build (PostgreSQL)"
    go_test pg ./scripts/with-postgres.sh "${GO}" test -tags pg \
      ./internal/pgstore/... ./internal/runtime/... ./internal/api/... ./cmd/switchyard-server/... || return 1
  elif [[ -n "${REQUIRE_PG:-}" ]]; then
    echo "coverage: no PostgreSQL and REQUIRE_PG is set" >&2
    return 1
  else
    echo "SKIP pg build: no PostgreSQL, so pg-tagged tests do not count (run scripts/install-local-postgres.sh)"
  fi
  step "Go: statement coverage of internal/ (minimum ${GO_MIN}%)"
  "${GO}" run ./tools/covreport -prefix "${module}/internal/" -trim "${module}/" -min "${GO_MIN}" \
    -json "${out}/go.json" "${profiles[@]}"
}

web_coverage() {
  step "Web: line coverage of web/src/engine"
  (cd web && "${NPM}" run --silent coverage)
}

duplication() {
  local lang="$1"
  step "Duplication: ${lang}"
  "${jscpd}" --config "tools/jscpd/${lang}.json" --output "${out}/duplication/${lang}" . || return 1
}

run_part() {
  local name="$1"
  shift
  if "$@"; then status[${name}]=pass; else status[${name}]=fail; fi
}

run_part go go_coverage
run_part web web_coverage
run_part dup_go duplication go
run_part dup_ts duplication ts

step "Summary"
GO_STATUS="${status[go]}" WEB_STATUS="${status[web]}" DUP_GO_STATUS="${status[dup_go]}" DUP_TS_STATUS="${status[dup_ts]}" \
  node scripts/coverage-summary.mjs "${out}"
for s in "${status[@]}"; do
  [[ "${s}" == pass ]] || exit 1
done
