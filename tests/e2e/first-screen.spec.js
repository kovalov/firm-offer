// The first screen, the promise record and the two-minute tour. No test here uses a model.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const PAGES = ["/", "/promises.html", "/judges.html", "/verify.html"];

/** Sign an offer at Volta and record it, as the page does. */
async function recordPromise(page) {
  const made = await page.request.post(`${VOLTA}/api/offers`, { data: { item_id: "halo-h3", city: "Kyiv" }, headers: { origin: VOLTA } });
  expect(made.status()).toBe(201);
  const { ref } = await made.json();
  const envelope = await (await page.request.get(`${VOLTA}/api/offers/${ref}`)).json();
  const recorded = await page.request.post("/ledger/promises", { data: { envelope } });
  expect(recorded.status()).toBe(201);
}

test("the first screen shows the example with its result, and its button starts the request", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await recordPromise(page);
  await installStubModel(page);
  await page.goto("/");
  await expect(page.locator('.story li[data-step="broken"]')).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#story-live")).toContainText(/In the ledger now: \d+ promises?, \d+ kept, \d+ broken\. The shops on this site are demo shops\./);
  const button = page.getByRole("button", { name: "Ask three shops now" });
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(button).toBeEnabled();
  await page.screenshot({ path: "tests/e2e/screenshots/first-screen-1280.png" });
  await button.click();
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveText("Find firm offers for Sonar SX-200 delivered to Kyiv.");
  // The first card of a shop is in view, so the visitor sees what to do next.
  await expect(page.locator("#agent-app .ns-consent").first()).toBeInViewport();
});

test("without the ledger, the first screen keeps its example", async ({ page }) => {
  await page.route("**/ledger/**", (route) => route.abort());
  await page.goto("/");
  await expect(page.locator("#story-live")).toHaveText("The shops on this site are demo shops. Try this story yourself");
});

test("the promise record checks the chain and shows the promises of a shop", async ({ page }) => {
  await recordPromise(page);
  await page.goto("/promises.html");
  await expect(page.locator("#record-status")).toHaveAttribute("data-ok", "true");
  await expect(page.locator("#record-status")).toContainText("and the ledger's signature. Every entry matches the hash chain.");
  const { count, demo } = await (await page.request.get(`/ledger/promises?shop=${encodeURIComponent(VOLTA)}`)).json();
  const card = page.locator(`.record[data-shop="${VOLTA}"]`);
  await expect(card.getByRole("heading", { name: "Volta Audio" })).toBeVisible();
  await expect(card.locator(".mark")).toHaveCount(count + demo.count);

  await page.goto(`/promises.html?shop=${encodeURIComponent(VOLTA)}`);
  await expect(page.locator(".record")).toHaveCount(1);
  await expect(page.locator(".record tbody tr")).toHaveCount(count + demo.count);
  await expect(page.locator(".record tbody tr").first()).toContainText("Halo H3");

  await page.goto("/promises.html?shop=https%3A%2F%2Fother.example");
  await expect(page.locator("#record-empty")).toHaveText("https://other.example has no promises in the ledger yet.");
});

test("the promise record shows nothing from a ledger with a changed entry", async ({ page }) => {
  await recordPromise(page);
  await page.route("**/ledger/entries?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.entries.find((entry) => entry.body.type === "promise").body.price.amount_minor = 1;
    await route.fulfill({ response, json: body });
  });
  await page.goto("/promises.html");
  await expect(page.locator("#record-status")).toHaveAttribute("data-ok", "false");
  await expect(page.locator("#record-status")).toContainText(/it is not intact: entry \d+ does not match the hash chain \(bad_hash\)/);
  await expect(page.locator(".record")).toHaveCount(0);
});

test("the check page gets a new signed offer with one click, and refuses each forgery", async ({ page }) => {
  await page.goto("/judges.html");
  await page.getByRole("link", { name: "Check a signed offer" }).click();
  await page.getByRole("button", { name: "Get a new signed offer to try" }).click();
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "confirmed");
  const buttons = page.locator("#forge-buttons button");
  await expect(buttons).toHaveCount(4);
  for (let index = 0; index < 4; index += 1) {
    await buttons.nth(index).click();
    await expect(page.locator("#forge-outcome")).toContainText("Not confirmed.");
  }
});

for (const width of [375, 1280]) {
  test(`the new pages at ${width} px have no horizontal scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const address of PAGES) {
      await page.goto(address);
      if (address === "/promises.html") await expect(page.locator("#record-status")).toHaveAttribute("data-ok", /./);
      const widths = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      expect(widths[0], address).toBeLessThanOrEqual(widths[1]);
      await page.screenshot({ path: `tests/e2e/screenshots/new${address.replace(/\W/g, "-")}-${width}.png`, fullPage: true });
    }
  });
}
