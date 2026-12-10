import { defineConfig, devices } from "@playwright/test";

/**
 * The smoke test of the deployed demo (e2e/live.spec.ts), against LIVE_URL, for example
 * https://switchyard.pages.dev. It starts no server: it checks what Cloudflare serves.
 */
const url = process.env.LIVE_URL;
if (url === undefined || !/^https?:\/\/[^/]+$/.test(url)) {
  throw new Error("playwright.live.config.ts: set LIVE_URL to the site's origin, for example https://switchyard.pages.dev");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: /live\.spec\.ts/,
  outputDir: "./test-results/live",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: { ...devices["Desktop Chrome"], baseURL: url, trace: "off" },
});
