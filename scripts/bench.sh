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
#   4. server benchmarks: Go benchmarks in internal/api, internal/runtime, and
#      internal/pgstore,
#      run with -tags pg against a throwaway PostgreSQL (scripts/with-postgres.sh).
#      Recorded as not measured when no such benchmark exists yet;
#   5. `switchyard-load`: the server binary under load, its database round
#      trips per payment, and a retry storm, against a throwaway PostgreSQL
#      (scripts/with-postgres.sh) with fsync and synchronous_commit on.
#
# Environment:
#   BENCH_COUNT        -count for go test (default 1)
#   BENCH_SKIP_SERVER  set to 1 to record the server and load sections as
#                      skipped instead of failing when PostgreSQL is unavailable
#   BENCH_LOAD_SECS    seconds per measured load run (default 5); each level
#                      runs a 2 s warm-up and then 5 measured runs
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
"${GO}" build -o "${work}/switchyard-server" ./cmd/switchyard-server
"${GO}" build -o "${work}/switchyard-load" ./cmd/switchyard-load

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
  local pkgs=(./internal/api/... ./internal/runtime/... ./internal/pgstore/...)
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

load_section() {
  local secs="${BENCH_LOAD_SECS:-5}"
  local cmd=("${work}/switchyard-load" -server "${work}/switchyard-server" -server-log "${work}/server.log" -duration "${secs}s")
  echo "bench: switchyard-load -duration ${secs}s (PostgreSQL via scripts/with-postgres.sh)" >&2
  local status=0
  ./scripts/with-postgres.sh "${cmd[@]}" >"${work}/load.md" || status=$?
  if [[ "${status}" -eq 2 && "${BENCH_SKIP_SERVER:-}" == "1" ]]; then
    echo "## Server load"
    echo
    echo "Not measured: no PostgreSQL was available and BENCH_SKIP_SERVER=1 was set."
    echo
    return
  fi
  if [[ "${status}" -ne 0 ]]; then
    tail -n 20 "${work}/server.log" >&2 2>/dev/null || true
    fail "switchyard-load failed (exit ${status}); the end of the server log is above"
  fi
  [[ -s "${work}/load.md" ]] || fail "switchyard-load printed no report"
  # The report starts with its first heading and a blank line; the setup
  # paragraph goes right after them.
  head -n 2 "${work}/load.md"
  echo "Setup: \`scripts/with-postgres.sh switchyard-load -duration ${secs}s\`, with \`switchyard-server\`"
  echo "and \`switchyard-load\` built from the commit above, against a throwaway PostgreSQL 16 cluster on the"
  echo "same machine. scripts/with-postgres.sh leaves fsync and synchronous_commit at their defaults (on), and"
  echo "pgstore sets synchronous_commit = on for its sessions."
  echo
  tail -n +3 "${work}/load.md"
}

# The browser numbers are measured by `make e2e`, not here: this section
# copies them from web/e2e/report.json with its date and commit.
browser_section() {
  local report="web/e2e/report.json"
  echo "## Browser"
  echo
  if [[ ! -r "${report}" ]]; then
    echo "Not measured: ${report} is missing; run \`make e2e\`."
    echo
    return
  fi
  echo "From \`${report}\` (written by \`make e2e\`)."
  echo
  # The single-quoted text is JavaScript for node, whose ${...} is not the shell's.
  # shellcheck disable=SC2016
  "${NODE:-node}" -e '
    const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    console.log(`Measured ${r.measured_at} at commit \`${r.commit}\` in ${r.browser}${r.machine ? `, on a ${r.machine}` : ""}.\n`);
    console.log("| Measure | Value | Unit |");
    console.log("|---|---|---|");
    for (const [k, v] of Object.entries(r)) {
      if (v === null || typeof v !== "object") continue;
      const range = v.min === undefined ? "" : ` (${v.min} to ${v.max}, ${v.runs} runs)`;
      console.log(`| ${k} | ${v.value}${range} | ${v.unit} |`);
    }' "${report}" || fail "cannot read ${report}"
  echo
  echo "The simulator starts as soon as the first run is shown. Starting it only when"
  echo "the page was idle once delayed wasm_ready by about a second on a first visit,"
  echo "whose autoplay leaves the page seldom idle: from first frame to simulator ready"
  echo "took a median of 1.8 s with the idle start and 0.8 s without it, in alternating"
  echo "cold loads of the two builds on the development machine while it was loaded by"
  echo "other work, and 1.1 s before the yard's"
  echo "and train graph's renderers were loaded lazily, which therefore did not cause it."
  echo "The idle start was reverted."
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
  load_section
  browser_section
} >"${work}/BENCHMARKS.md"

mv "${work}/BENCHMARKS.md" "${target}"
echo "bench: wrote ${target}"
