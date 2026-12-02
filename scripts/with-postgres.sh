#!/usr/bin/env bash
# Runs a command with SWITCHYARD_TEST_DATABASE_URL pointing at a throwaway
# PostgreSQL 16 database, then tears it down.
#
# Order of preference:
#   1. SWITCHYARD_TEST_DATABASE_URL already set: use it as is.
#   2. Local PostgreSQL binaries (PG_BIN, or ~/.cache/switchyard/pg installed by
#      scripts/install-local-postgres.sh): start a temporary cluster.
#   3. Docker: start the compose.yaml service.
# Exits 2 if none is available.
set -euo pipefail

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
  docker compose up -d --wait postgres
  trap 'docker compose down -v >/dev/null 2>&1 || true' EXIT
  export SWITCHYARD_TEST_DATABASE_URL="postgres://switchyard:switchyard@127.0.0.1:5432/switchyard?sslmode=disable"
  "$@"
  exit $?
fi

echo "with-postgres: no PostgreSQL available (run scripts/install-local-postgres.sh or install Docker)" >&2
exit 2
