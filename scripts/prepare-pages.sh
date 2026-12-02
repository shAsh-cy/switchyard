#!/usr/bin/env bash
# Writes web/dist/_headers from deploy/cloudflare/_headers, with the API
# origin in the Content-Security-Policy connect-src. Run after the web build
# and before uploading web/dist to Cloudflare Pages.
#
# Usage: SWITCHYARD_API_ORIGIN=https://switchyard-server.onrender.com scripts/prepare-pages.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dist="${root}/web/dist"
template="${root}/deploy/cloudflare/_headers"
origin="${SWITCHYARD_API_ORIGIN:-}"

if [[ ! -f "${dist}/index.html" ]]; then
  echo "prepare-pages: ${dist}/index.html not found; build the web app first" >&2
  exit 2
fi
# An origin only: scheme, host, optional port. No path, no wildcard. Plain
# http is accepted for a local preview only.
https_re='^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'
local_re='^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'
if [[ ! "${origin}" =~ ${https_re} && ! "${origin}" =~ ${local_re} ]]; then
  echo "prepare-pages: set SWITCHYARD_API_ORIGIN to the API origin, for example https://switchyard-server.onrender.com (got '${origin}')" >&2
  exit 2
fi

sed "s|__API_ORIGIN__|${origin}|g" "${template}" >"${dist}/_headers"
if grep -q '__API_ORIGIN__' "${dist}/_headers"; then
  echo "prepare-pages: placeholder left in ${dist}/_headers" >&2
  exit 1
fi
echo "prepare-pages: wrote ${dist}/_headers with connect-src 'self' ${origin}"
