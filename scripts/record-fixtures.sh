#!/usr/bin/env bash
# Records the focused stories of the web recorder from the simulator, so
# that the bundled traces are real runs that anyone can reproduce. The runs
# are the story= lines of testdata/seeds/stories.txt, found by
# `switchyard-sim stories` (see testdata/seeds/README.md):
#
#   clean             a payment between two banks with no fault
#   timeout           Credit lost, credit deadline, cancel, void, REVERSED
#   bug               M05: the smallest run in which money is created
#   already-credited  credit applied, result lost, ALREADY_CREDITED, COMPLETED
#   recovery          switch crash after a commit; recovery re-sends
#
# Writes web/src/fixtures/<story>.bin for each line, in file order, and
# stories.json, which records each story's seed, focus transaction, event
# count, state hash, trace SHA-256, and violation as the CLI reported them.
# The CLI's run summaries (and their workload sizes) are kept next to the
# traces as <story>.json only while the script runs.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
NODE="${NODE:-node}"
stories="testdata/seeds/stories.txt"
out="web/src/fixtures"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
sim="${tmp}/switchyard-sim"
"${GO}" build -tags mutation -o "${sim}" ./cmd/switchyard-sim

manifest=()
while read -r line; do
  line="${line%%#*}"
  [[ "${line}" == *story=* ]] || continue
  read -r -a fields <<<"${line}"
  args=(--seed "${fields[0]}")
  story="" txn=""
  for f in "${fields[@]:1}"; do
    case "${f}" in
      story=*) story="${f#story=}" ;;
      txn=*) txn="${f#txn=}" ;;
      *=*) args+=("--${f%%=*}" "${f#*=}") ;;
      M[0-9][0-9]:I*) args+=(--mutations "${f%%:*}") ;;
      *) args+=(--profile "${f}") ;;
    esac
  done
  status=0
  "${sim}" run "${args[@]}" --record "${out}/${story}.bin" --json >"${tmp}/${story}.json" || status=$?
  # A run that violates an invariant exits 1, which is expected for the bug.
  if [[ "${status}" -ne 0 && "${status}" -ne 1 ]]; then
    echo "record-fixtures: ${story}: switchyard-sim run ${args[*]} failed with exit code ${status}" >&2
    exit 1
  fi
  echo "${story}: switchyard-sim run ${args[*]}, txn ${txn}"
  manifest+=("${story}=${txn}=${tmp}/${story}.json")
done <"${stories}"

if [[ "${#manifest[@]}" -eq 0 ]]; then
  echo "record-fixtures: no story= lines in ${stories}" >&2
  exit 1
fi
"${NODE}" web/scripts/story-manifest.mjs "${manifest[@]}" >"${out}/stories.json"
echo "record-fixtures: wrote ${out}/stories.json"
ls -l "${out}"/*.bin
