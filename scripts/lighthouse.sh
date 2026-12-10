#!/usr/bin/env bash
# Runs Lighthouse (pinned in web/package.json) on the production build,
# served by `vite preview` with the deployed headers (web/vite.config.ts),
# in Playwright's Chromium. Only localhost is contacted unless LH_URL is set.
#
# Runs Lighthouse LH_RUNS times (default 5), writes the median run by
# performance score to web/lighthouse/report.json (committed), and fails
# when a category score of that run is below its budget:
#   LH_MIN_PERFORMANCE     default 95
#   LH_MIN_ACCESSIBILITY   default 95
# LH_URL=https://... runs it against a deployed site instead of a local
# build, and LH_REPORT sets where the median run is written (default
# web/lighthouse/report.json).
# Settings: web/lighthouse/config.json (Lighthouse defaults: mobile form
# factor, simulated throttling). Build the WASM module first (make
# lighthouse does), as the deployed build includes it.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}/web"
NPM="${NPM:-npm}"
PORT="${LH_PORT:-4174}"
CDP_PORT="${LH_CDP_PORT:-9334}"
# Lighthouse runs; the median by performance score is kept.
RUNS="${LH_RUNS:-5}"
url="${LH_URL:-http://localhost:${PORT}/}"
report="${LH_REPORT:-lighthouse/report.json}"
# How long to wait for the preview server and Chromium.
READY_SECS=60

if [[ -z "${LH_URL:-}" ]]; then
  if [[ ! -f src/wasm/sim.wasm ]]; then
    echo "lighthouse: web/src/wasm/sim.wasm not found; run make wasm first" >&2
    exit 2
  fi
  "${NPM}" run --silent build >/dev/null
fi

chrome="$(node -e 'import("@playwright/test").then((m) => console.log(m.chromium.executablePath()))')"
if [[ ! -x "${chrome}" ]]; then
  echo "lighthouse: Chromium not found at ${chrome}; run npx playwright install chromium" >&2
  exit 2
fi

# wait_for URL: poll until URL answers, for at most READY_SECS.
wait_for() {
  for _ in $(seq "${READY_SECS}"); do
    if node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "$1"; then
      return 0
    fi
    sleep 1
  done
  echo "lighthouse: ${1} not ready after ${READY_SECS} s" >&2
  return 1
}

# Job control gives each background job its own process group, so that
# killing the group also stops the children npx and Chromium start.
set -m
pids=()
profile="$(mktemp -d "${TMPDIR:-/tmp}/swlh.XXXXXX")"
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
  for pid in "${pids[@]}"; do
    kill -TERM -- "-${pid}" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  case "${profile}" in */swlh.*) rm -rf -- "${profile}" ;; esac
}
trap cleanup EXIT

if [[ -z "${LH_URL:-}" ]]; then
  npx --no-install vite preview --port "${PORT}" --strictPort >/dev/null 2>&1 &
  pids+=("$!")
fi
wait_for "${url}"

# Chromium is started here rather than by Lighthouse: Lighthouse's launcher
# looks for a Windows Chrome when it detects WSL.
"${chrome}" --headless=new --no-sandbox --no-first-run --disable-gpu \
  --remote-debugging-port="${CDP_PORT}" --user-data-dir="${profile}" about:blank >/dev/null 2>&1 &
pids+=("$!")
wait_for "http://127.0.0.1:${CDP_PORT}/json/version"

# Scores vary from run to run; the budget applies to the median run.
runs=()
# A run that ends in a Lighthouse runtime error (for example NO_NAVSTART,
# "Something went wrong with recording the trace", seen on GitHub's hosted
# runners) produced no scores, so it is run again, at most ATTEMPTS times.
# The budget below still applies to every scored run.
ATTEMPTS=3
for n in $(seq "${RUNS}"); do
  for attempt in $(seq "${ATTEMPTS}"); do
    if npx --no-install lighthouse "${url}" --port="${CDP_PORT}" \
      --config-path=lighthouse/config.json \
      --output=json --output-path="${profile}/run-${n}.json" --quiet; then
      break
    fi
    if (( attempt == ATTEMPTS )); then
      echo "lighthouse: run ${n} failed ${ATTEMPTS} times" >&2
      exit 1
    fi
    echo "lighthouse: run ${n} attempt ${attempt} failed; running it again" >&2
  done
  runs+=("${profile}/run-${n}.json")
done

LH_MIN_PERFORMANCE="${LH_MIN_PERFORMANCE:-95}" LH_MIN_ACCESSIBILITY="${LH_MIN_ACCESSIBILITY:-95}" \
  node "${root}/scripts/lighthouse-budget.mjs" "${report}" "${runs[@]}"
