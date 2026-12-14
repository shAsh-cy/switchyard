#!/usr/bin/env bash
# Builds the simulator for the browser: web/src/wasm/sim.wasm from
# ./cmd/switchyard-wasm (with the mutation tag, so the web app can enable
# injected bugs), plus the matching wasm_exec.js from the Go distribution.
# Both are git-ignored. The web app imports them through Vite, so the
# production build gives them content-hashed names under dist/assets/.
# Prints the raw and brotli-compressed sizes.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
GO="${GO:-go}"
out="web/src/wasm"

if [[ ! -d cmd/switchyard-wasm ]]; then
  echo "build-wasm: ./cmd/switchyard-wasm does not exist yet" >&2
  exit 2
fi

mkdir -p "${out}"
GOOS=js GOARCH=wasm "${GO}" build -tags mutation -trimpath -ldflags='-s -w' \
  -o "${out}/sim.wasm" ./cmd/switchyard-wasm

goroot="$("${GO}" env GOROOT)"
support=""
# Go 1.24 moved the support files from misc/wasm to lib/wasm.
for dir in "${goroot}/lib/wasm" "${goroot}/misc/wasm"; do
  if [[ -f "${dir}/wasm_exec.js" ]]; then
    support="${dir}/wasm_exec.js"
    break
  fi
done
if [[ -z "${support}" ]]; then
  echo "build-wasm: wasm_exec.js not found under ${goroot}/lib/wasm or ${goroot}/misc/wasm" >&2
  exit 1
fi
# The module-cache toolchain ships its files read-only; install writes a
# file the next build can overwrite.
install -m 0644 "${support}" "${out}/wasm_exec.js"

raw="$(wc -c <"${out}/sim.wasm" | tr -d ' ')"
if command -v brotli >/dev/null 2>&1; then
  br="$(brotli -c -q 11 "${out}/sim.wasm" | wc -c | tr -d ' ')"
elif command -v node >/dev/null 2>&1; then
  br="$(node -e '
    const fs = require("fs"), zlib = require("zlib");
    const buf = fs.readFileSync(process.argv[1]);
    const q = zlib.constants.BROTLI_PARAM_QUALITY;
    process.stdout.write(String(zlib.brotliCompressSync(buf, { params: { [q]: 11 } }).length));
  ' "${out}/sim.wasm")"
else
  br="unknown (neither brotli nor node is installed)"
fi

echo "build-wasm: ${out}/sim.wasm"
echo "  raw:    ${raw} bytes"
echo "  brotli: ${br} bytes (quality 11)"
echo "  wasm_exec.js copied from ${support}"
