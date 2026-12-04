import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
/** A second build of the app, with VITE_API_URL pointing at the local sandbox server. */
const SANDBOX_PORT = 4174;
/** The sandbox server, with in-memory storage and generated dev secrets. */
const API_PORT = 8090;

/** The environment without inherited Switchyard settings, so the server always uses memory storage. */
function env(extra: Record<string, string>): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith("SWITCHYARD_") && e[0] !== "VITE_API_URL"),
  );
  return { ...base, ...extra };
}

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results/artifacts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    { name: "chromium", testIgnore: /sandbox\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "sandbox",
      testMatch: /sandbox\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${SANDBOX_PORT}` },
    },
  ],
  // Tests run against production builds, served by `vite preview`.
  webServer: [
    {
      command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      env: env({}),
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // SWITCHYARD_DATABASE_URL is unset, so the server keeps state in memory; -dev generates its secrets.
      command: "go run ./cmd/switchyard-server serve -dev",
      cwd: "..",
      url: `http://localhost:${API_PORT}/healthz`,
      env: env({ SWITCHYARD_ADDR: `:${API_PORT}`, SWITCHYARD_WEB_ORIGIN: `http://localhost:${SANDBOX_PORT}` }),
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: `npx vite build --outDir test-results/dist-sandbox --emptyOutDir --bypass-lock && npx vite preview --outDir test-results/dist-sandbox --port ${SANDBOX_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${SANDBOX_PORT}`,
      env: env({ VITE_API_URL: `http://localhost:${API_PORT}` }),
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
