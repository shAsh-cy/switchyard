#!/usr/bin/env bash
# Runs the sandbox server and the Vite dev server together. Ctrl-C, or
# either process exiting, stops both.
#
# Configuration, in order of precedence: the environment, then .env (see
# .env.example), then these development defaults:
#   SWITCHYARD_DATABASE_URL  unset: a throwaway PostgreSQL cluster started by
#                            scripts/with-postgres.sh and deleted on exit
#   SWITCHYARD_KEY_PEPPER    unset: 32 random bytes for this run only, so API
#   SWITCHYARD_LINK_KEY      keys created in one session stop working after a
#                            restart
#   SWITCHYARD_ADDR          127.0.0.1:8080
#   SWITCHYARD_WEB_ORIGIN    http://localhost:5173 (the Vite default)
#   VITE_API_URL             http://${SWITCHYARD_ADDR}, the server below
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
NPM="${NPM:-npm}"

if [[ ! -d cmd/switchyard-server ]]; then
  echo "dev: ./cmd/switchyard-server does not exist yet" >&2
  exit 2
fi
if [[ ! -d web/node_modules ]]; then
  echo "dev: web/node_modules is missing; run make web-install" >&2
  exit 2
fi

if [[ -f .env ]]; then
  # Values already in the environment win over .env.
  while IFS='=' read -r key value; do
    [[ "${key}" =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    if [[ -z "${!key:-}" ]]; then
      export "${key}=${value}"
    fi
  done <.env
fi

if [[ -z "${SWITCHYARD_DATABASE_URL:-}" ]]; then
  if [[ -z "${SWITCHYARD_TEST_DATABASE_URL:-}" ]]; then
    # Re-enter this script with a throwaway database.
    exec ./scripts/with-postgres.sh "$0" "$@"
  fi
  export SWITCHYARD_DATABASE_URL="${SWITCHYARD_TEST_DATABASE_URL}"
fi

random_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
export SWITCHYARD_KEY_PEPPER="${SWITCHYARD_KEY_PEPPER:-$(random_hex)}"
export SWITCHYARD_LINK_KEY="${SWITCHYARD_LINK_KEY:-$(random_hex)}"
export SWITCHYARD_ADDR="${SWITCHYARD_ADDR:-127.0.0.1:8080}"
export SWITCHYARD_WEB_ORIGIN="${SWITCHYARD_WEB_ORIGIN:-http://localhost:5173}"
# The web app's Sandbox view calls the server started below; without this
# it would say that no sandbox API is available.
# An address without a host (":8080", as in .env.example) listens on every
# interface; the browser reaches it on the loopback address.
api_addr="${SWITCHYARD_ADDR}"
[[ "${api_addr}" == :* ]] && api_addr="127.0.0.1${api_addr}"
export VITE_API_URL="${VITE_API_URL:-http://${api_addr}}"

work="$(mktemp -d "${TMPDIR:-/tmp}/swdev.XXXXXX")"
"${GO}" build -o "${work}/switchyard-server" ./cmd/switchyard-server

# Job control puts each background job in its own process group, so that
# killing the group also stops the children npm and Vite start.
set -m
pids=()
# shellcheck disable=SC2317,SC2329 # invoked by the EXIT trap (SC2317 in shellcheck before 0.10)
cleanup() {
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do
    kill -TERM -- "-${pid}" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  case "${work}" in */swdev.*) rm -rf -- "${work}" ;; esac
}
trap cleanup EXIT INT TERM

"${work}/switchyard-server" &
pids+=("$!")
(cd web && exec "${NPM}" run dev) &
pids+=("$!")

echo "dev: server on http://${SWITCHYARD_ADDR}, web app on ${SWITCHYARD_WEB_ORIGIN}; Ctrl-C stops both"
status=0
wait -n || status=$?
exit "${status}"
