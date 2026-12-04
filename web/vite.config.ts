/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * The headers of the "/*" rule in deploy/cloudflare/_headers, the template
 * that scripts/prepare-pages.sh fills in for the deployment. The preview
 * serves them so end-to-end tests run under the deployed policy. Two
 * differences, both in the Content-Security-Policy: the API origin
 * placeholder becomes the origin of VITE_API_URL (or nothing), as
 * prepare-pages.sh does, and upgrade-insecure-requests is dropped, because
 * the preview is served over plain http.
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
    let value = line.slice(colon + 1).trim();
    if (name === "Content-Security-Policy") {
      value = value
        .split(";")
        .map((d) => d.trim().replace(" __API_ORIGIN__", origin === "" ? "" : ` ${origin}`))
        .filter((d) => d !== "upgrade-insecure-requests")
        .join("; ");
    }
    headers[name] = value;
  }
  if (headers["Content-Security-Policy"] === undefined) throw new Error("deploy/cloudflare/_headers sets no Content-Security-Policy");
  return headers;
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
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
  },
}));
