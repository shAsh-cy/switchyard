import { readFileSync } from "node:fs";
import { expect, test, type Response } from "@playwright/test";
import { freezeFrameUrl, story } from "./stories.ts";

/**
 * Smoke test of the deployed demo (playwright.live.config.ts, LIVE_URL). It checks what the host serves, not the
 * app's behaviour, which the other specs cover: the headers of deploy/cloudflare/_headers as scripts/prepare-pages.sh
 * writes them for the API origin in LIVE_API_ORIGIN (as SWITCHYARD_API_ORIGIN; unset or "none" for a site without the
 * sandbox API), the WebAssembly module served compressed with its content type,
 * the first playing frame, and the caught-bug story's freeze-frame from a deep link.
 */

/** The API origin the site was built with, as playwright.live.config.ts checked it; "none" without one. */
const apiOriginEnv = process.env.LIVE_API_ORIGIN ?? "";
const apiOrigin = apiOriginEnv === "" ? "none" : apiOriginEnv;

/**
 * The headers the `/*` rule of deploy/cloudflare/_headers sets, with connect-src 'self' plus the API origin, or 'self'
 * only without one, as scripts/prepare-pages.sh fills in the placeholder.
 */
function expectedHeaders(): Map<string, string> {
  const text = readFileSync(new URL("../../deploy/cloudflare/_headers", import.meta.url), "utf8").replaceAll(
    " __API_ORIGIN__",
    apiOrigin === "none" ? "" : ` ${apiOrigin}`,
  );
  const out = new Map<string, string>();
  let inAll = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    if (!line.startsWith(" ")) {
      inAll = line.trim() === "/*";
      continue;
    }
    const at = line.indexOf(":");
    if (inAll && at > 0) out.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return out;
}

test("serves the security headers and Content-Security-Policy of deploy/cloudflare/_headers", async ({ request }) => {
  const want = expectedHeaders();
  expect(want.has("content-security-policy")).toBe(true);
  for (const path of ["/", "/index.html"]) {
    const r = await request.get(path);
    expect(r.status(), path).toBe(200);
    const got = r.headers();
    for (const [name, value] of want) expect(got[name], `${path} ${name}`).toBe(value);
    expect(got["cache-control"], `${path} cache-control`).toBe("no-cache");
  }
});

test("serves the WebAssembly module compressed, as application/wasm, and the simulator loads it", async ({ page, request }) => {
  const wasm: Response[] = [];
  page.on("response", (r) => {
    if (new URL(r.url()).pathname.endsWith(".wasm")) wasm.push(r);
  });
  await page.goto("/");
  await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const first = wasm[0];
  expect(first, "the page fetched no .wasm file").toBeDefined();
  if (first === undefined) return;
  const path = new URL(first.url()).pathname;
  expect(path.startsWith("/assets/"), path).toBe(true);
  // Asked as a browser asks, the module comes compressed and with the content type that streaming compilation needs.
  const r = await request.get(path, { headers: { "accept-encoding": "br, gzip" } });
  expect(r.status()).toBe(200);
  const h = r.headers();
  expect(h["content-type"]).toBe("application/wasm");
  expect(["br", "gzip", "zstd"], `content-encoding ${h["content-encoding"] ?? "none"}`).toContain(h["content-encoding"]);
  expect(h["cache-control"]).toBe("public, max-age=31536000, immutable");
});

test("plays the first frame of the bundled story", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/");
  await page.waitForFunction(() => (document.querySelector("[data-testid='position']")?.getAttribute("data-seq") ?? "0") !== "0");
  const ms = await page.evaluate(() => performance.now());
  console.log(`first playing frame: ${ms.toFixed(0)} ms after navigation start`);
  expect(errors, errors.join("\n")).toEqual([]);
});

test("a deep link to the caught-bug story opens its freeze-frame", async ({ page }) => {
  const bug = story("bug");
  await page.goto(freezeFrameUrl(bug));
  const card = page.getByTestId("violation-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(`(I${String(bug.violation?.invariantId ?? 0)})`);
  await expect(card.getByTestId("violation-balance")).toContainText("INR created, money not conserved");
  await expect(card.getByTestId("violation-step-1")).toBeVisible();
});
