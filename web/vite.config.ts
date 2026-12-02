/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The simulator worker is a module worker (src/engine/wasm/browser.ts).
  worker: { format: "es" },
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
    // The deployment's strict policy, so end-to-end tests catch anything it would block.
    headers: {
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
  },
});
