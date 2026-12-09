// Checks bundle budgets after `npm run build`:
//   initial JavaScript (entry chunk plus its static imports) <= 180 KB gzip
//   WebAssembly (dist/**/*.wasm, as emitted by the build)      <= 1.5 MB brotli
//   no JavaScript in dist carries the end-to-end tests' layout probe (VITE_LAYOUT_PROBE)
// Exits non-zero when a budget is exceeded, the probe is present, or the build output is missing.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const KB = 1024;
const JS_BUDGET = 180 * KB;
const WASM_BUDGET = 1.5 * KB * KB;
const root = new URL("..", import.meta.url).pathname;
const dist = join(root, "dist");
const manifestPath = join(dist, ".vite", "manifest.json");

if (!existsSync(manifestPath)) {
  console.error(`size: ${manifestPath} not found; run npm run build first`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const entries = Object.entries(manifest).filter(([, c]) => c.isEntry);
if (entries.length === 0) {
  console.error("size: no entry chunk in the manifest");
  process.exit(1);
}

// Walk static imports only: dynamic imports load later and are not initial.
const initial = new Set();
const visit = (key) => {
  const chunk = manifest[key];
  if (chunk === undefined || initial.has(chunk.file)) return;
  initial.add(chunk.file);
  for (const dep of chunk.imports ?? []) visit(dep);
};
for (const [key] of entries) visit(key);

const kb = (n) => `${(n / KB).toFixed(1)} KB`;
let failed = false;
let jsGzip = 0;
for (const file of [...initial].filter((f) => f.endsWith(".js")).sort()) {
  const bytes = readFileSync(join(dist, file));
  const gz = gzipSync(bytes, { level: 9 }).length;
  jsGzip += gz;
  console.log(`  ${file}: ${kb(bytes.length)} raw, ${kb(gz)} gzip`);
}
console.log(`initial JavaScript: ${kb(jsGzip)} gzip (budget ${kb(JS_BUDGET)})`);
if (jsGzip > JS_BUDGET) failed = true;

const wasmFiles = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".wasm")) wasmFiles.push(p);
  }
};
walk(dist);
for (const file of wasmFiles) {
  const br = brotliCompressSync(readFileSync(file), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  console.log(`WebAssembly ${file.slice(root.length)}: ${kb(br)} brotli (budget ${kb(WASM_BUDGET)})`);
  if (br > WASM_BUDGET) failed = true;
}
if (wasmFiles.length === 0) console.log("WebAssembly: none in dist (run make wasm before the build), budget not checked");

// The timeline's layout probe is for the end-to-end tests' build only (src/ui/recorder/Timeline.tsx): a production
// build, which never sets VITE_LAYOUT_PROBE, must not carry it.
const PROBE = "__switchyardLayoutProbe";
const scripts = [];
const walkJs = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkJs(p);
    else if (name.endsWith(".js")) scripts.push(p);
  }
};
walkJs(dist);
const probed = scripts.filter((f) => readFileSync(f, "utf8").includes(PROBE));
if (probed.length > 0) {
  console.error(`size: ${probed.map((f) => f.slice(root.length)).join(", ")} carries the layout probe ${PROBE}; build without VITE_LAYOUT_PROBE`);
  failed = true;
} else {
  console.log(`layout probe: not in the build (${String(scripts.length)} scripts checked)`);
}

if (failed) {
  console.error("size: budget exceeded");
  process.exit(1);
}
