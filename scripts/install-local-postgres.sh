#!/usr/bin/env bash
# Installs PostgreSQL 16 server binaries into ~/.cache/switchyard/pg without
# root, by downloading the Ubuntu packages and extracting them. Used for tests
# on machines without Docker. Ubuntu or Debian with apt only.
set -euo pipefail

dest="${HOME}/.cache/switchyard/pg"
if [[ -x "${dest}/usr/lib/postgresql/16/bin/postgres" ]]; then
  echo "PostgreSQL already installed in ${dest}"
  exit 0
fi
download="$(mktemp -d /tmp/swpgdeb.XXXXXX)"
trap 'case "${download}" in /tmp/swpgdeb.*) rm -rf -- "${download}" ;; esac' EXIT
(cd "${download}" && apt-get download postgresql-16 postgresql-client-16 libpq5)
mkdir -p "${dest}"
for deb in "${download}"/*.deb; do
  dpkg -x "${deb}" "${dest}"
done
"${dest}/usr/lib/postgresql/16/bin/postgres" --version
