// Smoke test on the production sites with the live model (Task 20). It sends one full
// request from a new browser profile and allows each shop on its consent card.
// Run it only on purpose: "npx playwright test -c playwright.prod.config.js". Each run
// makes 11 to 13 model calls through the production proxy. When a signing shop gets an
// unconfirmed row, the test writes the runtime trace to SMOKE_TRACE_DIR (or test-results).

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

const SHOPS = {
  "https://voltaudio-shop.pages.dev": "Volta Audio",
  "https://northbeam-electronics.pages.dev": "Northbeam Electronics",
  "https://cornergadget-shop.pages.dev": "Corner Gadget",
};
const STATES = ["confirmed", "out_of_stock", "unconfirmed"];
// The shops that sign their offers. Corner Gadget does not sign, so its row is always unconfirmed.
const SIGNING = ["https://voltaudio-shop.pages.dev", "https://northbeam-electronics.pages.dev"];

test("one full request on the live sites gives a table with three rows and a clean console", async ({ page }) => {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));

  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.", { timeout: 30_000 });
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();

  // Answer each consent card with "Allow", never with "Always allow".
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 120_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }

  const rows = page.locator("#results-rows tr");
  await expect(rows).toHaveCount(3);
  const shown = await rows.evaluateAll((list) => list.map((tr) => ({ shop: tr.dataset.shop, state: tr.dataset.state, reason: tr.dataset.reason ?? null })));
  test.info().annotations.push({ type: "rows", description: JSON.stringify(shown) });
  // A signing shop without a confirmed or out_of_stock row: keep the runtime trace, so the
  // next failure comes with the tool calls and the text of each agent. The fields are the
  // same as in the Northbeam diagnosis.
  if (shown.some((row) => SIGNING.includes(row.shop) && row.state === "unconfirmed")) {
    const trace = await page.evaluate(() => window.__nsweb.trace.events
      .filter((e) => (e.kind === "tool" && e.phase === "end")
        || (e.kind === "agent" && e.phase !== "update")
        || (e.kind === "model_call" && e.phase === "end")
        || ["agent_result", "composition_skip", "composition_limit", "consent", "remote_call", "error"].includes(e.kind)
        || (e.kind === "remote" && e.phase !== "update"))
      .map((e) => ({
        seq: e.seq, kind: e.kind, phase: e.phase, origin: e.origin, agent: e.agent, network: e.network,
        tool: e.tool, args: e.args, result: e.resultPreview, status: e.status, error: e.error, httpStatus: e.httpStatus,
        text: e.text, peer: e.peerOrigin, decision: e.decision,
      })));
    // Playwright clears test-results at the next run. SMOKE_TRACE_DIR keeps the file.
    const dir = process.env.SMOKE_TRACE_DIR;
    if (dir) mkdirSync(dir, { recursive: true });
    const file = dir ? path.join(dir, `trace-unconfirmed-${new Date().toISOString().replace(/[:.]/g, "-")}.json`) : test.info().outputPath("trace-unconfirmed.json");
    writeFileSync(file, JSON.stringify({ rows: shown, trace }, null, 2));
    await test.info().attach("trace-unconfirmed.json", { path: file, contentType: "application/json" });
    console.log(`Trace of the unconfirmed row: ${file}`);
  }
  expect(shown.map((row) => row.shop).sort()).toEqual(Object.keys(SHOPS).sort());
  for (const row of shown) expect(STATES).toContain(row.state);
  // The table shows a shop that the model left out as "not_asked". The model must ask all shops.
  await expect(page.locator('#results-rows tr[data-reason="not_asked"]')).toHaveCount(0);
  // A used-up allowance is an HTTP 200, so it gives no console error. The notice shows it.
  await expect(page.locator("#model-notice")).toBeHidden();
  expect(await page.locator("#agent-app").textContent()).not.toContain("Skipped");
  expect(errors).toEqual([]);
});
