#!/usr/bin/env bash
# Runs a command with SWITCHYARD_TEST_DATABASE_URL pointing at a throwaway
# PostgreSQL 16 database, then tears it down.
#
# Order of preference:
#   1. SWITCHYARD_TEST_DATABASE_URL already set: use it as is.
#   2. Local PostgreSQL binaries (PG_BIN, or ~/.cache/switchyard/pg installed by
#      scripts/install-local-postgres.sh): start a temporary cluster.
#   3. Docker: start a throwaway container (image pinned by digest below).
# Exits 2 if none is available.
set -euo pipefail

# postgres:16.15-alpine, multi-platform index digest, looked up on 2026-12-02 with
#   curl -sI -H "Authorization: Bearer $TOKEN" \
#     -H "Accept: application/vnd.oci.image.index.v1+json" \
#     https://registry-1.docker.io/v2/library/postgres/manifests/16.15-alpine
PG_IMAGE="${PG_IMAGE:-postgres:16.15-alpine@sha256:aa6cb33cf4c19c765cefcf48d96176258800870a9a1e930ad126200f9d825139}"
# How long to wait for the server to accept connections.
PG_READY_SECS=60

if [[ -n "${SWITCHYARD_TEST_DATABASE_URL:-}" ]]; then
  exec "$@"
fi

PG_ROOT="${HOME}/.cache/switchyard/pg"
PG_BIN="${PG_BIN:-${PG_ROOT}/usr/lib/postgresql/16/bin}"

if [[ -x "${PG_BIN}/postgres" ]]; then
  if [[ -d "${PG_ROOT}/usr/lib/x86_64-linux-gnu" ]]; then
    export LD_LIBRARY_PATH="${PG_ROOT}/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:${LD_LIBRARY_PATH}}"
  fi
  workdir="$(mktemp -d /tmp/swpg.XXXXXX)"
  port=$(( 40000 + RANDOM % 20000 ))
  # shellcheck disable=SC2317,SC2329 # invoked by the EXIT trap (SC2317 in shellcheck before 0.10)
  cleanup() {
    "${PG_BIN}/pg_ctl" -D "${workdir}/data" -m immediate -w stop >/dev/null 2>&1 || true
    case "${workdir}" in
      /tmp/swpg.*) rm -rf -- "${workdir}" ;;
    esac
  }
  trap cleanup EXIT
  "${PG_BIN}/initdb" -D "${workdir}/data" -U switchyard --auth=trust -E UTF8 >/dev/null
  "${PG_BIN}/pg_ctl" -D "${workdir}/data" -l "${workdir}/log" -w \
    -o "-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start >/dev/null
  "${PG_BIN}/createdb" -h 127.0.0.1 -p "${port}" -U switchyard switchyard_test
  export SWITCHYARD_TEST_DATABASE_URL="postgres://switchyard@127.0.0.1:${port}/switchyard_test?sslmode=disable"
  "$@"
  exit $?
fi

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  name="switchyard-pg-$$"
  port=$(( 40000 + RANDOM % 20000 ))
  trap 'docker rm -f -v "${name}" >/dev/null 2>&1 || true' EXIT
  docker run -d --rm --name "${name}" -p "127.0.0.1:${port}:5432" \
    -e POSTGRES_USER=switchyard -e POSTGRES_PASSWORD=switchyard -e POSTGRES_DB=switchyard_test \
    "${PG_IMAGE}" >/dev/null
  ready=""
  for _ in $(seq "${PG_READY_SECS}"); do
    if docker exec "${name}" pg_isready -q -h 127.0.0.1 -U switchyard -d switchyard_test; then
      ready=yes
      break
    fi
    sleep 1
  done
  if [[ -z "${ready}" ]]; then
    echo "with-postgres: container ${name} not ready after ${PG_READY_SECS} s" >&2
    exit 1
  fi
  export SWITCHYARD_TEST_DATABASE_URL="postgres://switchyard:switchyard@127.0.0.1:${port}/switchyard_test?sslmode=disable"
  "$@"
  exit $?
fi

echo "with-postgres: no PostgreSQL available (run scripts/install-local-postgres.sh or install Docker)" >&2
exit 2
