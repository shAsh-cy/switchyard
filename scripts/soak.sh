#!/usr/bin/env bash
# Runs a long simulator search. On a violation it keeps the search log, the
# failing seed, and the trace of that seed in an output directory, so that CI
# can upload them as an artifact.
#
# Usage: scripts/soak.sh SECONDS [START_SEED]
#   START_SEED defaults to the UTC date followed by six zeros (for example
#   20261202000000), so each night explores new seeds and any night can be
#   repeated exactly.
#   SOAK_OUT sets the output directory (default: $TMPDIR/switchyard-soak).
#
# What this script relies on in cmd/switchyard-sim:
#   - `search --duration D --start S` exits non-zero on a violation and
#     prints the failing seed as `seed=<n>` or `seed <n>` on its last line
#     that mentions a seed;
#   - `run --seed <n> --trace <file>` writes the trace of one seed.
set -euo pipefail

secs="${1:?usage: soak.sh SECONDS [START_SEED]}"
start="${2:-$(date -u +%Y%m%d)000000}"
for n in "${secs}" "${start}"; do
  if [[ ! "${n}" =~ ^[0-9]+$ ]]; then
    echo "soak: SECONDS and START_SEED must be decimal integers, got ${n}" >&2
    exit 2
  fi
done
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
out="${SOAK_OUT:-${TMPDIR:-/tmp}/switchyard-soak}"

if [[ ! -d cmd/switchyard-sim ]]; then
  echo "soak: ./cmd/switchyard-sim does not exist yet" >&2
  exit 2
fi
mkdir -p "${out}"

bin="${out}/.bin"
mkdir -p "${bin}"
"${GO}" build -tags mutation -o "${bin}/switchyard-sim" ./cmd/switchyard-sim
sim="${bin}/switchyard-sim"

echo "soak: search --duration ${secs}s --start ${start}" | tee "${out}/search.log"
set +e
"${sim}" search --duration "${secs}s" --start "${start}" 2>&1 | tee -a "${out}/search.log"
status="${PIPESTATUS[0]}"
set -e
if [[ "${status}" -eq 0 ]]; then
  echo "soak: no violation"
  exit 0
fi

# Skip the first log line, which is this script's own echo of --start.
seed="$(tail -n +2 "${out}/search.log" | grep -Eio 'seed[ =:]+[0-9]+' | tail -n 1 | grep -Eo '[0-9]+$' || true)"
if [[ -z "${seed}" ]]; then
  echo "soak: search exited with ${status} and printed no seed; see ${out}/search.log" >&2
  exit "${status}"
fi
echo "${seed}" >"${out}/seed.txt"
echo "soak: violation at seed ${seed}; recording its trace"
if ! "${sim}" run --seed "${seed}" --trace "${out}/seed-${seed}.trace" >"${out}/run.log" 2>&1; then
  echo "soak: the replay of seed ${seed} exited non-zero (expected for a violation); see ${out}/run.log"
fi
if [[ ! -s "${out}/seed-${seed}.trace" ]]; then
  echo "soak: no trace was written for seed ${seed}; see ${out}/run.log" >&2
fi
exit "${status}"
