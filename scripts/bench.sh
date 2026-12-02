#!/usr/bin/env bash
# Regenerates docs/BENCHMARKS.md. Every number in that file comes from a
# command this script runs on the current machine; nothing is typed in by
# hand. If a command is missing or fails, the script stops and leaves the
# existing file untouched.
#
# Sections:
#   1. machine: CPU model, cores, OS, Go version, commit, date (UTC);
#   2. `switchyard-sim bench --json` (built with -tags mutation, as `make sim`);
#   3. `go test -run '^$' -bench . -benchmem ./internal/sim/...`;
#   4. server benchmarks: Go benchmarks in internal/api and internal/runtime,
#      run with -tags pg against a throwaway PostgreSQL (scripts/with-postgres.sh).
#      Recorded as not measured when no such benchmark exists yet.
#
# Environment:
#   BENCH_COUNT        -count for go test (default 1)
#   BENCH_SKIP_SERVER  set to 1 to record the server section as skipped
#                      instead of failing when PostgreSQL is unavailable
set -euo pipefail
shopt -s inherit_errexit 2>/dev/null || true

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
count="${BENCH_COUNT:-1}"
target="docs/BENCHMARKS.md"

fail() {
  echo "bench: $*" >&2
  exit 1
}

[[ -d cmd/switchyard-sim ]] || fail "./cmd/switchyard-sim does not exist yet; nothing to measure"

work="$(mktemp -d "${TMPDIR:-/tmp}/swbench.XXXXXX")"
trap 'case "${work}" in */swbench.*) rm -rf -- "${work}" ;; esac' EXIT

"${GO}" build -o "${work}/benchfmt" ./tools/benchfmt
"${GO}" build -tags mutation -o "${work}/switchyard-sim" ./cmd/switchyard-sim

cpu_model() {
  if [[ -r /proc/cpuinfo ]] && grep -q -m1 'model name' /proc/cpuinfo; then
    grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | sed 's/^ *//'
  elif command -v sysctl >/dev/null 2>&1 && sysctl -n machdep.cpu.brand_string >/dev/null 2>&1; then
    sysctl -n machdep.cpu.brand_string
  else
    echo "unknown"
  fi
}

os_name() {
  local pretty=""
  if [[ -r /etc/os-release ]]; then
    # shellcheck source=/dev/null
    pretty="$(. /etc/os-release && echo "${PRETTY_NAME:-}")"
  fi
  echo "${pretty:+${pretty}, }$(uname -srm)"
}

commit_desc() {
  local sha
  sha="$(git rev-parse HEAD)"
  if [[ -n "$(git status --porcelain -- . ':!docs/BENCHMARKS.md')" ]]; then
    echo "\`${sha}\` plus uncommitted changes"
  else
    echo "\`${sha}\`"
  fi
}

git rev-parse HEAD >/dev/null 2>&1 || fail "not inside a git checkout; the commit cannot be recorded"
# Collected before any benchmark runs so that a failure here stops early.
m_cpu="$(cpu_model)"
m_cores="$(getconf _NPROCESSORS_ONLN)"
m_os="$(os_name)"
m_go="$("${GO}" env GOVERSION)"
m_commit="$(commit_desc)"
m_date="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

machine_section() {
  echo "## Machine"
  echo
  echo "| Item | Value |"
  echo "|---|---|"
  echo "| CPU | ${m_cpu} |"
  echo "| Logical cores | ${m_cores} |"
  echo "| OS | ${m_os} |"
  echo "| Go | ${m_go} |"
  echo "| Commit | ${m_commit} |"
  echo "| Date (UTC) | ${m_date} |"
  echo
}

sim_section() {
  echo "bench: switchyard-sim bench --json" >&2
  "${work}/switchyard-sim" bench --json >"${work}/sim.json" ||
    fail "switchyard-sim bench --json failed"
  echo "## Simulator throughput"
  echo
  echo "Command: \`switchyard-sim bench --json\` (binary built with \`-tags mutation\`)."
  echo
  "${work}/benchfmt" -format json <"${work}/sim.json" || fail "cannot format the simulator JSON"
  echo
}

go_bench_section() {
  echo "bench: go test -bench ./internal/sim/..." >&2
  "${GO}" test -run '^$' -bench . -benchmem -count "${count}" ./internal/sim/... >"${work}/sim-go.txt" ||
    fail "go test -bench ./internal/sim/... failed; output in ${work}/sim-go.txt is discarded"
  echo "## Simulator Go benchmarks"
  echo
  echo "Command: \`go test -run '^\$' -bench . -benchmem -count ${count} ./internal/sim/...\`."
  echo
  "${work}/benchfmt" -format gotest <"${work}/sim-go.txt" || fail "no Go benchmark results in internal/sim"
  echo
}

server_section() {
  local pkgs=(./internal/api/... ./internal/runtime/...)
  echo "## Server benchmarks"
  echo
  if ! grep -rlq --include='*_test.go' '^func Benchmark' internal/api internal/runtime 2>/dev/null; then
    echo "Not measured: internal/api and internal/runtime have no Go benchmarks yet."
    echo
    return
  fi
  local cmd=("${GO}" test -tags pg -run '^$' -bench . -benchmem -count "${count}" "${pkgs[@]}")
  echo "bench: ${cmd[*]} (PostgreSQL via scripts/with-postgres.sh)" >&2
  local status=0
  ./scripts/with-postgres.sh "${cmd[@]}" >"${work}/server.txt" || status=$?
  if [[ "${status}" -eq 2 && "${BENCH_SKIP_SERVER:-}" == "1" ]]; then
    echo "Not measured: no PostgreSQL was available and BENCH_SKIP_SERVER=1 was set."
    echo
    return
  fi
  [[ "${status}" -eq 0 ]] || fail "server benchmarks failed (exit ${status}); set BENCH_SKIP_SERVER=1 to skip without PostgreSQL"
  echo "Command: \`go test -tags pg -run '^\$' -bench . -benchmem -count ${count} ${pkgs[*]}\` against a throwaway PostgreSQL 16."
  echo
  "${work}/benchfmt" -format gotest <"${work}/server.txt" || fail "no server benchmark results"
  echo
}

{
  echo "# Benchmarks"
  echo
  echo "Generated by \`make bench\` (\`scripts/bench.sh\`). Do not edit by hand:"
  echo "rerun the command. Numbers depend on the machine below."
  echo
  machine_section
  sim_section
  go_bench_section
  server_section
} >"${work}/BENCHMARKS.md"

mv "${work}/BENCHMARKS.md" "${target}"
echo "bench: wrote ${target}"
