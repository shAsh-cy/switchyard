import { spawnSync } from "node:child_process";
import { defineConfig, devices } from "@playwright/test";

/**
 * A port for one of the e2e servers: the value of `name` in the environment
 * when set (to pin a port), otherwise a port the kernel reports free right
 * now. Other checkouts on the same machine run their own previews and
 * servers, so fixed ports clash. The choice is stored back in the
 * environment, so test workers, which load this file again, see the same
 * ports as the runner that started the servers.
 */
function port(name: string): number {
  const pinned = Number(process.env[name]);
  if (Number.isInteger(pinned) && pinned > 0 && pinned < 65536) return pinned;
  const probe = "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close();});";
  const r = spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" });
  const found = Number(r.stdout);
  if (r.status !== 0 || !Number.isInteger(found) || found <= 0) {
    throw new Error(`playwright.config.ts: could not find a free port for ${name}: ${r.stderr || `exit ${String(r.status)}`}`);
  }
  process.env[name] = String(found);
  return found;
}

const HOST = "127.0.0.1";
/**
 * The app as deployed, a production build served by `vite preview`, with one difference: VITE_LAYOUT_PROBE=1 lets the
 * tests read what the timeline drew (Timeline.tsx). It goes to its own directory, so web/dist, which the size budget
 * checks for the probe, stays a production build.
 */
const PORT = port("E2E_PORT");
/** A second build of the app, with VITE_API_URL pointing at the local sandbox server. */
const SANDBOX_PORT = port("E2E_SANDBOX_PORT");
/** The sandbox server, with in-memory storage and generated dev secrets. */
const API_PORT = port("E2E_API_PORT");

/** The environment without inherited Switchyard settings, so the server always uses memory storage. */
function env(extra: Record<string, string>): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith("SWITCHYARD_") && e[0] !== "VITE_API_URL" && e[0] !== "VITE_LAYOUT_PROBE"),
  );
  return { ...base, ...extra };
}

/**
 * Every server pipes its stdout and stderr, prefixed with its name, so a
 * server that fails to start shows its own error. No server is reused: each
 * must be this checkout's build, and the ports are chosen free.
 */
const server = { stdout: "pipe", stderr: "pipe", reuseExistingServer: false } as const;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results/artifacts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: {
    baseURL: `http://${HOST}:${String(PORT)}`,
    trace: "off",
    permissions: ["clipboard-read", "clipboard-write"],
    // The app follows the system's colour scheme until a theme is chosen; the tests start from its default, dark.
    colorScheme: "dark",
  },
  projects: [
    { name: "chromium", testIgnore: /(sandbox|live)\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "sandbox",
      testMatch: /sandbox\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://${HOST}:${String(SANDBOX_PORT)}` },
    },
  ],
  webServer: [
    {
      ...server,
      name: "app",
      command: `npx tsc -b && npx vite build --outDir test-results/dist-app --emptyOutDir --bypass-lock && npx vite preview --outDir test-results/dist-app --host ${HOST} --port ${String(PORT)} --strictPort --bypass-lock`,
      url: `http://${HOST}:${String(PORT)}`,
      env: env({ VITE_LAYOUT_PROBE: "1" }),
      timeout: 120_000,
    },
    {
      ...server,
      name: "sandbox-api",
      // SWITCHYARD_DATABASE_URL is unset, so the server keeps state in memory; -dev generates its secrets.
      command: "go run ./cmd/switchyard-server serve -dev",
      cwd: "..",
      url: `http://${HOST}:${String(API_PORT)}/healthz`,
      env: env({ SWITCHYARD_ADDR: `${HOST}:${String(API_PORT)}`, SWITCHYARD_WEB_ORIGIN: `http://${HOST}:${String(SANDBOX_PORT)}` }),
      timeout: 180_000,
    },
    {
      ...server,
      name: "sandbox-app",
      command: `npx vite build --outDir test-results/dist-sandbox --emptyOutDir --bypass-lock && npx vite preview --outDir test-results/dist-sandbox --host ${HOST} --port ${String(SANDBOX_PORT)} --strictPort --bypass-lock`,
      url: `http://${HOST}:${String(SANDBOX_PORT)}`,
      env: env({ VITE_API_URL: `http://${HOST}:${String(API_PORT)}` }),
      timeout: 180_000,
    },
  ],
});
