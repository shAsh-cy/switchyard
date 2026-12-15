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
#   SOAK_MUTATIONS, for example M09 or M03,M04, injects those bugs into the
#   search and the replay (the binary is then built with -tags mutation).
#   SOAK_COUNT, if set, runs exactly that many seeds instead of SECONDS
#   (`search --count`), prints the result as JSON, and keeps it as
#   result.json: the form of web/src/gen/soak.json's result.
#   A search with an injected bug is expected to fail quickly; it checks
#   that a failing seed and its trace come out as they should.
#
# What this script relies on in cmd/switchyard-sim:
#   - `search --duration D --start S` exits non-zero on a violation and
#     prints the failing seed as `seed=<n>` or `seed <n>` on its last line
#     that mentions a seed;
#   - `run --seed <n> --trace <file>` writes the trace of one seed.
set -euo pipefail

secs="${1:?usage: soak.sh SECONDS [START_SEED]}"
start="${2:-$(date -u +%Y%m%d)000000}"
count="${SOAK_COUNT:-}"
for n in "${secs}" "${start}" ${count:+"${count}"}; do
  if [[ ! "${n}" =~ ^[0-9]+$ ]]; then
    echo "soak: SECONDS, START_SEED and SOAK_COUNT must be decimal integers, got ${n}" >&2
    exit 2
  fi
done
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
out="${SOAK_OUT:-${TMPDIR:-/tmp}/switchyard-soak}"
mutations="${SOAK_MUTATIONS:-}"
mutation_args=()
if [[ -n "${mutations}" ]]; then
  if [[ ! "${mutations}" =~ ^M[0-9]{2}(,M[0-9]{2})*$ ]]; then
    echo "soak: SOAK_MUTATIONS must be a comma-separated list such as M09 or M03,M04, got ${mutations}" >&2
    exit 2
  fi
  mutation_args=(--mutations "${mutations}")
fi

if [[ ! -d cmd/switchyard-sim ]]; then
  echo "soak: ./cmd/switchyard-sim does not exist yet" >&2
  exit 2
fi
mkdir -p "${out}"

# Injected bugs need the mutation hooks; without them the binary is the
# production simulator, as the recorded soak in web/src/gen/soak.json is.
tags=()
if [[ -n "${mutations}" ]]; then
  tags=(-tags mutation)
fi
bin="${out}/.bin"
mkdir -p "${bin}"
"${GO}" build "${tags[@]}" -o "${bin}/switchyard-sim" ./cmd/switchyard-sim
sim="${bin}/switchyard-sim"

if [[ -n "${count}" ]]; then
  limit=(--count "${count}" --json)
else
  limit=(--duration "${secs}s")
fi
echo "soak: search ${limit[*]} --start ${start} ${mutation_args[*]}" | tee "${out}/search.log"
set +e
if [[ -n "${count}" ]]; then
  "${sim}" search "${limit[@]}" --start "${start}" "${mutation_args[@]}" >"${out}/result.json" 2>>"${out}/search.log"
  status="$?"
  cat "${out}/result.json" >>"${out}/search.log"
  cat "${out}/result.json"
else
  "${sim}" search "${limit[@]}" --start "${start}" "${mutation_args[@]}" 2>&1 | tee -a "${out}/search.log"
  status="${PIPESTATUS[0]}"
fi
set -e
if [[ "${status}" -eq 0 ]]; then
  echo "soak: no violation"
  exit 0
fi

# Skip the first log line, which is this script's own echo of --start. The
# JSON form names the failing seed as "seed": N in its violation.
seed="$(tail -n +2 "${out}/search.log" | grep -Eio '"?seed"?[ =:]+[0-9]+' | tail -n 1 | grep -Eo '[0-9]+$' || true)"
if [[ -z "${seed}" ]]; then
  echo "soak: search exited with ${status} and printed no seed; see ${out}/search.log" >&2
  exit "${status}"
fi
echo "${seed}" >"${out}/seed.txt"
echo "soak: violation at seed ${seed}; recording its trace"
if ! "${sim}" run --seed "${seed}" "${mutation_args[@]}" --trace "${out}/seed-${seed}.trace" >"${out}/run.log" 2>&1; then
  echo "soak: the replay of seed ${seed} exited non-zero (expected for a violation); see ${out}/run.log"
fi
if [[ ! -s "${out}/seed-${seed}.trace" ]]; then
  echo "soak: no trace was written for seed ${seed}; see ${out}/run.log" >&2
fi
exit "${status}"
