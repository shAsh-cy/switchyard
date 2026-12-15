/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * The headers of the "/*" rule in deploy/cloudflare/_headers, the template
 * that scripts/prepare-pages.sh fills in for the deployment. The preview
 * serves the same headers, so end-to-end tests run under the deployed
 * policy. The one difference: the API origin placeholder in connect-src
 * becomes the origin of VITE_API_URL, or nothing when it is unset, as
 * prepare-pages.sh does with SWITCHYARD_API_ORIGIN. upgrade-insecure-requests
 * stays: the browser does not upgrade http://localhost, so the http preview
 * still loads (the Playwright suite passes with it in Chromium).
 */
function deployedHeaders(apiUrl: string | undefined): Record<string, string> {
  const template = readFileSync(new URL("../deploy/cloudflare/_headers", import.meta.url), "utf8");
  const lines = template.split("\n");
  const start = lines.indexOf("/*");
  if (start < 0) throw new Error("deploy/cloudflare/_headers has no /* rule");
  const origin = apiUrl === undefined || apiUrl === "" ? "" : new URL(apiUrl).origin;
  const headers: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  ")) break;
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim();
    headers[name] = line
      .slice(colon + 1)
      .trim()
      .replace(" __API_ORIGIN__", origin === "" ? "" : ` ${origin}`);
  }
  if (headers["Content-Security-Policy"] === undefined) throw new Error("deploy/cloudflare/_headers sets no Content-Security-Policy");
  return headers;
}

/**
 * Writes the trace of the first bundled story (the run the recorder opens on
 * at "/") into index.html as a data block, in base64, which
 * src/engine/sim/pageFixtures.ts reads. The run is then decoded before React
 * first renders, so the page's first frame holds its yard and its steps
 * instead of a fetch later: on a phone the first step is the largest text on
 * the first screen, and largest contentful paint waits for it (ADR 0030). A
 * data block is never executed, so the strict script policy does not apply.
 * The other stories are fetched as files.
 */
function firstStoryInPage(): Plugin {
  const dir = new URL("./src/fixtures/", import.meta.url);
  return {
    name: "switchyard-first-story",
    transformIndexHtml() {
      const manifest = JSON.parse(readFileSync(new URL("stories.json", dir), "utf8")) as { stories: { id: string; file: string }[] };
      const first = manifest.stories[0];
      if (first === undefined) throw new Error("src/fixtures/stories.json lists no story");
      const trace = readFileSync(new URL(first.file, dir)).toString("base64");
      return [{ tag: "script", attrs: { type: "application/octet-stream", "data-story": first.id }, children: trace, injectTo: "body" }];
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), firstStoryInPage()],
  // The simulator worker is a module worker (src/engine/wasm/browser.ts).
  worker: { format: "es" as const },
  build: {
    manifest: true,
    target: "es2022",
    sourcemap: false,
    // Fixtures are fetched as files, never inlined as data URLs, so the
    // strict CSP needs no data: source for connect-src.
    assetsInlineLimit: 0,
  },
  preview: {
    port: 4173,
    strictPort: true,
    headers: deployedHeaders(loadEnv(mode, process.cwd(), "VITE_").VITE_API_URL),
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node" as const,
    // The layout and checkpoint tests sweep every step of every bundled story; on a loaded machine (load 25 to 35)
    // single tests took 6 to 28 s and failed the 5 s default. The limit only stops a hung test: no assertion depends
    // on it, and the frame-budget tests measure their own timings.
    testTimeout: 30_000,
    // `npm run coverage` (make coverage): line coverage of the engines,
    // every source file under src/engine counted, gate in thresholds.
    coverage: {
      provider: "v8" as const,
      include: ["src/engine/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.ts", "src/**/*.test.tsx"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "../coverage/web",
      thresholds: { lines: 80 },
    },
  },
}));
