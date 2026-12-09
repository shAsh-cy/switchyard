import { expect, test, type Page } from "@playwright/test";
import { captureAll } from "./screens.ts";

// Runs against the build with VITE_API_URL set and the local sandbox server
// (in-memory storage), both started by playwright.config.ts.

/** What each scenario ends in (api/openapi.yaml, Scenario). */
const SCENARIOS = [
  { scenario: "none", status: "COMPLETED" },
  { scenario: "beneficiary_declines", status: "REVERSED" },
  { scenario: "credit_timeout", status: "REVERSED" },
  { scenario: "credit_result_lost", status: "COMPLETED" },
] as const;

async function pay(page: Page): Promise<string> {
  await page.getByTestId("send-payment").click();
  const result = page.getByTestId("payment-result");
  await expect(result).toBeVisible({ timeout: 30_000 });
  await expect(result).not.toHaveAttribute("data-status", "PENDING", { timeout: 60_000 });
  // The send button is enabled again once the accounts are refreshed.
  await expect(page.getByTestId("send-payment")).toBeEnabled({ timeout: 30_000 });
  // The outcome shows next to the form, without scrolling.
  await expect(page.getByTestId("latest-result")).toBeInViewport();
  await expect(page.getByTestId("latest-result")).toHaveAttribute("data-status", (await result.getAttribute("data-status")) ?? "");
  return (await result.getAttribute("data-status")) ?? "";
}

test("sandbox: waking, creating, a payment per scenario, and errors", async ({ page }) => {
  test.setTimeout(300_000);

  // The server is asleep: health checks fail until the route is released.
  await page.route("**/healthz", (route) => route.abort("connectionrefused"));
  await page.goto("/?view=sandbox");
  await expect(page.getByTestId("sandbox-waking")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("connection")).toContainText("Waking");
  await captureAll(page, "sandbox", "waking");
  await page.unroute("**/healthz");
  await expect(page.getByTestId("connection")).toContainText("Connected to", { timeout: 30_000 });
  await expect(page.getByTestId("sandbox-waking")).toBeHidden();
  await captureAll(page, "sandbox", "connected");

  await page.getByTestId("create-sandbox").click();
  await expect(page.getByTestId("sandbox-card")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("api-key")).toHaveText(/^sk_sbx_/);
  expect(await page.getByTestId("accounts").locator("tbody tr").count()).toBeGreaterThanOrEqual(2);
  await captureAll(page, "sandbox", "created");

  for (const s of SCENARIOS) {
    await page.getByLabel("Scenario").selectOption(s.scenario);
    expect(await pay(page)).toBe(s.status);
    const states = page.getByTestId("status-timeline").locator("li[data-state]");
    await expect(states.last()).toHaveAttribute("data-state", s.status);
    await expect(page.getByTestId("sandbox-error")).toBeHidden();
    // Each time reads on one line, the column as wide as its widest value; and within the wait the request allowed
    // (design review 11, finding 1: "+14211.9491 s", its "s" wrapped).
    for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      const cells = await page.getByTestId("row-time").evaluateAll((els) => els.map((el) => ({ text: el.textContent ?? "", lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) })));
      for (const c of cells) {
        expect(c.lines, `${s.scenario} at ${String(size.width)} px: ${c.text}`).toBe(1);
        expect(Number(/[\d.]+/.exec(c.text)?.[0] ?? "0") * (c.text.endsWith(" ms") ? 0.001 : 1), c.text).toBeLessThan(60);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await captureAll(page, "sandbox", `payment-${s.scenario}`);
  }

  // Insufficient funds: one rupee more than the payer has.
  await page.getByTestId("overdraw").click();
  expect(await pay(page)).toBe("FAILED");
  await captureAll(page, "sandbox", "payment-insufficient_funds");

  // The form offers no payment to the payer's own account (design review 9, finding 23).
  const payer = await page.getByLabel("Payer").inputValue();
  expect(await page.getByLabel("Payee").locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).not.toContain(payer);
  // Validation: the server refuses an amount over its limit (100,000,000.00 INR).
  await page.getByLabel("Amount (INR)").fill("999999999.00");
  // The field says what to change in INR, under it and tied to it (design review 10, J11).
  await expect(page.getByTestId("amount-error")).toHaveText("Amount must be 0.01 to 100,000,000.00 INR.");
  await expect(page.getByLabel("Amount (INR)")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Amount (INR)")).toHaveAttribute("aria-describedby", /\bamount-error\b/);
  // The demo sends it anyway to show the server's 422, and the button says so (design review 11, K9).
  await expect(page.getByTestId("send-payment")).toHaveText("Send anyway (the server will refuse it)");
  await expect(page.getByTestId("send-payment")).toBeEnabled();
  // Leaving the field groups the amount as the help and the error write it.
  await page.getByLabel("Amount (INR)").blur();
  await expect(page.getByLabel("Amount (INR)")).toHaveValue("999,999,999.00");
  await page.getByTestId("send-payment").click();
  const error = page.getByTestId("sandbox-error");
  await expect(error).toHaveAttribute("data-kind", "validation", { timeout: 15_000 });
  // The banner keeps the HTTP details: status, problem code, and the server's own detail.
  await expect(error).toContainText("422");
  await expect(error).toContainText("validation_failed");
  await expect(error.getByTestId("sandbox-error-detail")).toContainText("amount must be");
  // The refused payment heads the curl list as rejected, not as the latest payment.
  const first = page.getByTestId("curl-entry").first();
  await expect(first).toHaveAttribute("data-rejected", "true");
  await expect(first).toContainText("rejected");
  await expect(first).not.toContainText("latest payment");
  await expect(first).toContainText("HTTP 422");
  // Commands scroll sideways instead of breaking inside a token.
  expect(await first.locator("pre").evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("pre");
  await captureAll(page, "sandbox", "error-validation");
  const oldAccounts = await page.getByTestId("accounts").locator("tbody td[title]").evaluateAll((tds) => tds.map((td) => td.getAttribute("title") ?? ""));

  // Rate limit: sandbox creation allows a burst of a few per address, then 429 with Retry-After.
  for (let i = 0; i < 10; i++) {
    await page.getByTestId("new-sandbox").click();
    // Done when the button is back, or the server refused: then it waits out the Retry-After (finding 28).
    await expect(page.getByTestId("new-sandbox")).toHaveText(/^New sandbox( in \d+ s)?$/, { timeout: 15_000 });
    await expect(async () => {
      const limited = (await error.count()) > 0 && (await error.getAttribute("data-kind")) === "rate-limited";
      expect(limited || (await page.getByTestId("new-sandbox").isEnabled())).toBe(true);
    }).toPass({ timeout: 15_000 });
    if ((await error.count()) > 0 && (await error.getAttribute("data-kind")) === "rate-limited") break;
  }
  await expect(error).toHaveAttribute("data-kind", "rate-limited");
  await expect(error).toContainText("429");
  await expect(page.getByTestId("retry-after")).toContainText("seconds");
  await expect(page.getByTestId("new-sandbox")).toBeDisabled();
  await expect(page.getByTestId("new-sandbox")).toHaveText(/^New sandbox in \d+ s$/);
  // The curl list belongs to the current sandbox: none of the first sandbox's accounts remain in it.
  const curl = (await page.getByTestId("curl").textContent()) ?? "";
  for (const id of oldAccounts) expect(curl).not.toContain(id);
  await captureAll(page, "sandbox", "error-rate-limit");
});
