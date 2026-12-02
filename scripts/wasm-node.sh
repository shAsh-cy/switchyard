#!/usr/bin/env bash
# Runs a Go command for GOOS=js GOARCH=wasm with Node.js as the executor.
# `go test` and `go run` look for go_js_wasm_exec on PATH; this script puts
# the copy shipped with the Go distribution there.
#
# Example: scripts/wasm-node.sh go test -tags mutation ./internal/sim/...
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: wasm-node.sh <go command> [args...]" >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "wasm-node: node is not on PATH" >&2
  exit 2
fi

goroot="$("${1}" env GOROOT)"
execdir=""
# Go 1.24 moved the support files from misc/wasm to lib/wasm.
for dir in "${goroot}/lib/wasm" "${goroot}/misc/wasm"; do
  if [[ -x "${dir}/go_js_wasm_exec" ]]; then
    execdir="${dir}"
    break
  fi
done
if [[ -z "${execdir}" ]]; then
  echo "wasm-node: go_js_wasm_exec not found under ${goroot}/lib/wasm or ${goroot}/misc/wasm" >&2
  exit 2
fi

export PATH="${execdir}:${PATH}"
export GOOS=js GOARCH=wasm
exec "$@"
