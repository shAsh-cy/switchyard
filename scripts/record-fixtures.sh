#!/usr/bin/env bash
# Records the three curated stories of the web recorder from the simulator,
# so that the bundled traces are real runs that anyone can reproduce:
#
#   clean    a payment between two banks that completes with no lost,
#            duplicated, or reordered message (profile calm)
#   timeout  a payment whose every Credit is lost, so the credit deadline
#            fires and the payment is reversed (profile timeouts)
#   bug      the first seed that violates an invariant with MUTATION enabled
#
# Writes web/src/fixtures/{clean,timeout,bug}.bin and stories.json, which
# records each story's seed, focus transaction, event count, state hash,
# trace SHA-256, and violation as the CLI reported them.
#
# Environment:
#   MUTATION     mutation of the caught-bug story (default M05)
#   BUG_PROFILE  fault profile of the caught-bug story (default swarm)
#   MAX_SEED     last seed tried for each story (default 200)
#
# Example: MUTATION=M09 scripts/record-fixtures.sh. M05 is the default
# because its first violating swarm seed (2) fails on a single transaction
# within about 6,300 events; M09's first (also 2) is caught only by the
# final audit, with no focus transaction, after about 50,000 events.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
NODE="${NODE:-node}"
MUTATION="${MUTATION:-M05}"
BUG_PROFILE="${BUG_PROFILE:-swarm}"
MAX_SEED="${MAX_SEED:-200}"
out="web/src/fixtures"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
sim="${tmp}/switchyard-sim"
"${GO}" build -tags mutation -o "${sim}" ./cmd/switchyard-sim

# find_story KIND PROFILE prints "SEED TXN" for the first seed whose run has
# a transaction that web/scripts/select-story.mjs accepts for KIND.
find_story() {
  local kind="$1" profile="$2" seed txn
  for ((seed = 1; seed <= MAX_SEED; seed++)); do
    "${sim}" replay --seed "${seed}" --profile "${profile}" --json >"${tmp}/replay.json"
    txn="$("${NODE}" web/scripts/select-story.mjs "${kind}" <"${tmp}/replay.json")"
    if [[ -n "${txn}" ]]; then
      echo "${seed} ${txn}"
      return 0
    fi
  done
  echo "record-fixtures: no ${kind} story in seeds 1 to ${MAX_SEED} of profile ${profile}" >&2
  return 1
}

# record ID SEED PROFILE MUTATIONS writes the trace and the run summary.
# A run that violates an invariant exits 1, which is expected for the bug.
record() {
  local id="$1" seed="$2" profile="$3" mutations="$4" status=0
  "${sim}" run --seed "${seed}" --profile "${profile}" --mutations "${mutations}" \
    --record "${out}/${id}.bin" --json >"${tmp}/${id}.json" || status=$?
  if [[ "${status}" -ne 0 && "${status}" -ne 1 ]]; then
    echo "record-fixtures: run of seed ${seed} failed with exit code ${status}" >&2
    return 1
  fi
}

read -r clean_seed clean_txn < <(find_story clean calm)
echo "clean: seed ${clean_seed}, profile calm, txn ${clean_txn}"
record clean "${clean_seed}" calm ""

read -r timeout_seed timeout_txn < <(find_story timeout timeouts)
echo "timeout: seed ${timeout_seed}, profile timeouts, txn ${timeout_txn}"
record timeout "${timeout_seed}" timeouts ""

status=0
"${sim}" search --mutations "${MUTATION}" --profile "${BUG_PROFILE}" --start 1 --count "${MAX_SEED}" \
  --workers 1 --json >"${tmp}/search.json" || status=$?
if [[ "${status}" -ne 1 ]]; then
  echo "record-fixtures: no ${MUTATION} violation in seeds 1 to ${MAX_SEED} of profile ${BUG_PROFILE}" >&2
  exit 1
fi
# The JavaScript below is single-quoted on purpose: the shell must not expand it.
# shellcheck disable=SC2016
read -r bug_seed bug_txn < <("${NODE}" -e '
  const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log(`${s.violation.seed} ${s.violation.txn}`);
' "${tmp}/search.json")
echo "bug: seed ${bug_seed}, profile ${BUG_PROFILE}, ${MUTATION}, txn ${bug_txn}"
record bug "${bug_seed}" "${BUG_PROFILE}" "${MUTATION}"

"${NODE}" web/scripts/story-manifest.mjs \
  "clean=${clean_txn}=${tmp}/clean.json" \
  "timeout=${timeout_txn}=${tmp}/timeout.json" \
  "bug=${bug_txn}=${tmp}/bug.json" >"${out}/stories.json"
echo "record-fixtures: wrote ${out}/stories.json"
ls -l "${out}"/*.bin
