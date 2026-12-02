#!/usr/bin/env bash
# Fails if web/src/gen/api.ts differs from what openapi-typescript (the
# version pinned in web/package-lock.json) produces from api/openapi.yaml.
# Fix a failure with `make gen`.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="${root}/web/node_modules/.bin/openapi-typescript"
if [[ ! -x "${bin}" ]]; then
  echo "check-api-types: ${bin} not found; run make web-install" >&2
  exit 2
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/swapi.XXXXXX")"
trap 'case "${tmp}" in */swapi.*) rm -rf -- "${tmp}" ;; esac' EXIT

(cd "${root}/web" && "${bin}" ../api/openapi.yaml -o "${tmp}/api.ts" >/dev/null)
if ! diff -u "${root}/web/src/gen/api.ts" "${tmp}/api.ts"; then
  echo "check-api-types: web/src/gen/api.ts is stale; run make gen and commit the result" >&2
  exit 1
fi
echo "check-api-types: web/src/gen/api.ts is current"
