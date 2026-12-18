// Smoke test on the production sites with the live model (Task 20). It sends one full
// request from a new browser profile and allows each shop on its consent card.
// Run it only on purpose: "npx playwright test -c playwright.prod.config.js". Each run
// makes about 13 model calls through the production proxy.

import { test, expect } from "@playwright/test";

const SHOPS = {
  "https://voltaudio-shop.pages.dev": "Volta Audio",
  "https://northbeam-electronics.pages.dev": "Northbeam Electronics",
  "https://cornergadget-shop.pages.dev": "Corner Gadget",
};
const STATES = ["confirmed", "out_of_stock", "unconfirmed"];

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
  expect(shown.map((row) => row.shop).sort()).toEqual(Object.keys(SHOPS).sort());
  for (const row of shown) expect(STATES).toContain(row.state);
  expect(await page.locator("#agent-app").textContent()).not.toContain("Skipped");
  expect(errors).toEqual([]);
});
