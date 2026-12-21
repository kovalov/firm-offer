// End-to-end tests of requests that the buyer types in the chat. The page treats them as it
// treats the form and the "Ask for delivery options" button.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";

const row = (page, origin) => page.locator(`#results-rows tr[data-shop="${origin}"]`);
const price = (page, origin) => row(page, origin).locator('[data-cell="price"]');

async function open(page, script = {}) {
  await installStubModel(page, { product: "Halo H3", ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
}

async function allowCards(page, cards) {
  const card = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < cards; shop += 1) await card.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

async function type(page, text, cards) {
  await page.locator("#ns-input").fill(text);
  await page.locator("#ns-send").click();
  await allowCards(page, cards);
}

async function sendForm(page, maxPrice) {
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  if (maxPrice) await page.getByLabel("Maximum price, EUR").fill(maxPrice);
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await allowCards(page, 3);
}

test("a chat request that names no shop shows the shop that the assistant did not ask", async ({ page }) => {
  await open(page, { shops: ["volta_audio", "northbeam_electronics"] });
  await type(page, "Find firm offers for Halo H3 delivered to Kyiv.", 2);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "not_asked");
});

test("delivery options typed after the form go into the shown table with its limits", async ({ page }) => {
  await open(page);
  await sendForm(page, "140");
  await expect(row(page, VOLTA)).toHaveAttribute("data-filter", "over_max_price");
  await type(page, "Show me the delivery options for Halo H3 to Kyiv.", 2);
  await expect(price(page, VOLTA)).toHaveAttribute("data-amount-minor", "13400");
  await expect(price(page, NORTHBEAM)).toHaveAttribute("data-amount-minor", "13500");
  await expect(row(page, VOLTA)).toHaveAttribute("data-group", "1");
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
});

test("delivery options typed as the first message make a table of the signing shops", async ({ page }) => {
  await open(page);
  await type(page, "Delivery options for Halo H3 delivered to Kyiv, please.", 2);
  await expect(page.locator("#results-rows tr")).toHaveCount(2);
  await expect(row(page, VOLTA)).toHaveAttribute("data-options", "2");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-options", "3");
});

test("delivery options typed for another product make a new table", async ({ page }) => {
  await open(page);
  await sendForm(page);
  await page.unroute("**/v1/chat/completions");
  await installStubModel(page, { product: "Sonar SX-200" });
  await type(page, "Delivery options for Sonar SX-200 delivered to Kyiv.", 2);
  await expect(page.locator("#results-rows tr")).toHaveCount(2);
  await expect(price(page, VOLTA)).toHaveAttribute("data-amount-minor", "17400");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "out_of_stock");
});

test("a firm offer request typed after delivery options goes back to round 1", async ({ page }) => {
  await open(page);
  await type(page, "Delivery options for Halo H3 delivered to Kyiv.", 2);
  await type(page, "Find firm offers for Halo H3 delivered to Kyiv.", 3);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(price(page, VOLTA)).toHaveAttribute("data-amount-minor", "14900");
});
