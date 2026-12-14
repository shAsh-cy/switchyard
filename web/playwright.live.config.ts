import { defineConfig, devices } from "@playwright/test";

/**
 * The smoke test of the deployed demo (e2e/live.spec.ts), against LIVE_URL, for example
 * https://switchyard-2td.pages.dev. It starts no server: it checks what Cloudflare serves.
 */
const url = process.env.LIVE_URL;
if (url === undefined || !/^https?:\/\/[^/]+$/.test(url)) {
  throw new Error("playwright.live.config.ts: set LIVE_URL to the site's origin, for example https://switchyard-2td.pages.dev");
}

/**
 * The sandbox API origin the site was built with (SWITCHYARD_API_ORIGIN of scripts/prepare-pages.sh), which the
 * expected Content-Security-Policy allows in connect-src; unset or "none" for a site without the API.
 */
const apiEnv = process.env.LIVE_API_ORIGIN ?? "";
const api = apiEnv === "" ? "none" : apiEnv;
if (api !== "none" && !/^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(api)) {
  throw new Error(`playwright.live.config.ts: LIVE_API_ORIGIN must be an https origin or none (got ${api})`);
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
