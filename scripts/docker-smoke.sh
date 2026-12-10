#!/usr/bin/env bash
# Smoke test of the server image: builds deploy/Dockerfile and starts it with
# PostgreSQL through compose.yaml (profile "server"), waits for /readyz,
# creates a sandbox, makes one payment per scenario in api/openapi.yaml plus
# one with insufficient funds, checks each terminal status, and runs
# `switchyard-server audit` inside the server container.
#
# Usage: scripts/docker-smoke.sh
#
# Environment:
#   SWITCHYARD_KEY_PEPPER, SWITCHYARD_LINK_KEY  generated for this run when
#                                               unset; never printed
#   SMOKE_BASE_URL     default http://127.0.0.1:8080 (compose.yaml's port)
#   SMOKE_READY_SECS   how long to wait for /readyz, default 120
#
# Leaves the containers running so that their logs can be read afterwards;
# stop them with `docker compose --profile server down` (add -v to drop
# the database volume). Needs docker with the compose plugin, curl, jq, and
# openssl.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
base="${SMOKE_BASE_URL:-http://127.0.0.1:8080}"
ready_secs="${SMOKE_READY_SECS:-120}"
# Seconds the API waits for a terminal status per request (its maximum),
# and how many such waits a payment gets before the smoke test gives up.
wait_secs=10
wait_rounds=6
# Amount of each scenario payment, in paise.
amount=100

fail() {
  echo "docker-smoke: $*" >&2
  exit 1
}

for tool in docker curl jq openssl; do
  command -v "${tool}" >/dev/null 2>&1 || fail "${tool} is not installed"
done

# Expected terminal status of each scenario, from the Scenario description in
# api/openapi.yaml.
declare -A expected=(
  [none]=COMPLETED
  [beneficiary_declines]=REVERSED
  [credit_timeout]=REVERSED
  [credit_result_lost]=COMPLETED
)
# The scenario list itself is read from the API contract, so a new scenario
# without an expectation above fails here instead of going untested.
mapfile -t scenarios < <(sed -n '/^    Scenario:/,/^      enum:/p' api/openapi.yaml |
  sed -n 's/^      enum: *\[\(.*\)\].*/\1/p' | tr -d ' ' | tr ',' '\n')
[[ "${#scenarios[@]}" -gt 0 ]] || fail "no Scenario enum found in api/openapi.yaml"
for s in "${scenarios[@]}"; do
  [[ -n "${expected[${s}]:-}" ]] || fail "scenario ${s} has no expected status in this script"
done

# Secrets for this run only. Exported for compose.yaml; never echoed.
if [[ -z "${SWITCHYARD_KEY_PEPPER:-}" ]]; then
  SWITCHYARD_KEY_PEPPER="$(openssl rand -hex 32)"
fi
if [[ -z "${SWITCHYARD_LINK_KEY:-}" ]]; then
  SWITCHYARD_LINK_KEY="$(openssl rand -hex 32)"
fi
export SWITCHYARD_KEY_PEPPER SWITCHYARD_LINK_KEY
export COMPOSE_PROFILES=server

echo "docker-smoke: docker compose up -d --build"
docker compose up -d --build

echo "docker-smoke: waiting for ${base}/readyz"
ready=""
for _ in $(seq "${ready_secs}"); do
  if curl -fsS -o /dev/null "${base}/readyz" 2>/dev/null; then
    ready=yes
    break
  fi
  sleep 1
done
[[ -n "${ready}" ]] || fail "${base}/readyz not ready after ${ready_secs} s"
curl -fsS "${base}/healthz" >/dev/null || fail "/healthz failed after /readyz succeeded"

work="$(mktemp -d "${TMPDIR:-/tmp}/swsmoke.XXXXXX")"
trap 'case "${work}" in */swsmoke.*) rm -rf -- "${work}" ;; esac' EXIT

curl -fsS --fail-with-body -X POST "${base}/v1/sandboxes" -o "${work}/sandbox.json" ||
  fail "POST /v1/sandboxes failed: $(cat "${work}/sandbox.json" 2>/dev/null)"
# The API key goes into a curl header file, so it never appears in a
# command line or in the log.
printf 'Authorization: Bearer %s\n' "$(jq -r '.api_key' "${work}/sandbox.json")" >"${work}/auth"
payer="$(jq -r '.accounts[0].id' "${work}/sandbox.json")"
payer_bank="$(jq -r '.accounts[0].bank' "${work}/sandbox.json")"
payer_available="$(jq -r '.accounts[0].available' "${work}/sandbox.json")"
payee="$(jq -r --arg b "${payer_bank}" '[.accounts[] | select(.bank != $b)][0].id // empty' "${work}/sandbox.json")"
[[ -n "${payee}" ]] || fail "the sandbox has no account outside ${payer_bank}"
echo "docker-smoke: sandbox $(jq -r '.sandbox_id' "${work}/sandbox.json"), payer ${payer} (${payer_bank}), payee ${payee}"

# pay NAME SCENARIO AMOUNT WANT: one payment, followed until terminal.
pay() {
  local name="$1" scenario="$2" amt="$3" want="$4"
  local body out="${work}/${name}.json"
  body="$(jq -nc --arg payer "${payer}" --arg payee "${payee}" --argjson amount "${amt}" --arg s "${scenario}" \
    '{payer: $payer, payee: $payee, amount: $amount} + (if $s == "" then {} else {scenario: $s} end)')"
  curl -fsS --fail-with-body -X POST "${base}/v1/payments?wait=${wait_secs}" \
    -H @"${work}/auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: smoke-${name}-$$" -d "${body}" -o "${out}" ||
    fail "${name}: POST /v1/payments failed: $(cat "${out}" 2>/dev/null)"
  local id status
  id="$(jq -r '.id' "${out}")"
  status="$(jq -r '.status' "${out}")"
  for _ in $(seq "${wait_rounds}"); do
    [[ "${status}" == "PENDING" ]] || break
    curl -fsS --fail-with-body "${base}/v1/payments/${id}?wait=${wait_secs}" -H @"${work}/auth" -o "${out}" ||
      fail "${name}: GET /v1/payments/${id} failed: $(cat "${out}" 2>/dev/null)"
    status="$(jq -r '.status' "${out}")"
  done
  local path
  path="$(jq -r '[.transitions[].state] | join(" > ")' "${out}")"
  echo "docker-smoke: ${name}: ${id} ${status} (${path})"
  [[ "${status}" == "${want}" ]] || fail "${name}: status ${status}, want ${want}"
}

for s in "${scenarios[@]}"; do
  pay "${s}" "${s}" "${amount}" "${expected[${s}]}"
done
# Insufficient funds has no scenario name: an amount above the payer's
# balance ends FAILED.
pay insufficient_funds "" "$((payer_available + 1))" FAILED

echo "docker-smoke: switchyard-server audit"
docker compose exec -T server /switchyard-server audit
echo "docker-smoke: ok"
