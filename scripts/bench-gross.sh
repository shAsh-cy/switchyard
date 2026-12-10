#!/usr/bin/env bash
# Fails on a gross benchmark regression between two docs/BENCHMARKS.md files
# written by scripts/bench.sh: the committed one (BASELINE) and one just
# measured on another machine (CURRENT), such as a GitHub-hosted runner.
#
# Usage: scripts/bench-gross.sh BASELINE CURRENT
#
# Numbers from different machines are not comparable to a few percent, so
# this check only catches a change that no machine difference explains.
# "Gross" means worse by more than BENCH_GROSS_FACTOR (default 4) on:
#   - simulator seeds per second per core (switchyard-sim bench), and
#   - ns/op of BenchmarkEventLoop (internal/sim).
# Per-core and per-op figures are used so that a runner with fewer cores is
# not penalised. A hosted runner core is at most about 2x slower than the
# machine the committed file was measured on; 4x leaves room for that and
# for noise on shared runners. The server and load sections depend on disk
# and PostgreSQL latency far more than on the code and are not compared;
# they are published as an artifact instead.
set -euo pipefail

baseline="${1:?usage: bench-gross.sh BASELINE CURRENT}"
current="${2:?usage: bench-gross.sh BASELINE CURRENT}"
factor="${BENCH_GROSS_FACTOR:-4}"
if [[ ! "${factor}" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  echo "bench-gross: BENCH_GROSS_FACTOR must be a positive number, got ${factor}" >&2
  exit 2
fi

# per_core FILE: seedsPerSecondPerCore from the simulator throughput table.
per_core() {
  awk -F'|' '$2 ~ /`seedsPerSecondPerCore`/ { gsub(/ /, "", $3); print $3; exit }' "$1"
}

# event_loop FILE: ns/op of BenchmarkEventLoop from the Go benchmark table.
event_loop() {
  awk -F'|' '$3 ~ /`BenchmarkEventLoop(-[0-9]+)?`/ { gsub(/ /, "", $5); print $5; exit }' "$1"
}

failed=0
# check NAME BASE CUR DIRECTION: DIRECTION is "higher" or "lower" is better.
check() {
  local name="$1" base="$2" cur="$3" better="$4"
  if [[ -z "${base}" || -z "${cur}" ]]; then
    echo "bench-gross: ${name}: missing in $([[ -z "${base}" ]] && echo "${baseline}" || echo "${current}")" >&2
    failed=1
    return
  fi
  local verdict
  verdict="$(awk -v b="${base}" -v c="${cur}" -v f="${factor}" -v d="${better}" 'BEGIN {
    gross = (d == "higher") ? (c * f < b) : (c > b * f)
    printf "%s", gross ? "GROSS REGRESSION" : "ok"
  }')"
  printf 'bench-gross: %-28s baseline %-14s current %-14s (%s is better, factor %s): %s\n' \
    "${name}" "${base}" "${cur}" "${better}" "${factor}" "${verdict}"
  [[ "${verdict}" == "ok" ]] || failed=1
}

check "seeds/s per core" "$(per_core "${baseline}")" "$(per_core "${current}")" higher
check "BenchmarkEventLoop ns/op" "$(event_loop "${baseline}")" "$(event_loop "${current}")" lower
exit "${failed}"
