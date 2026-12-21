// End-to-end tests: a correct signed offer for another city or another item than the buyer's
// form is not confirmed. The shop agent is a model, so it can ask its shop for the wrong city.
// In a live run on 20.12.2026 an agent asked for Warsaw when the buyer asked for Kyiv.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";

// The buyer's form says product and city. script says what the shop agents ask their shops for.
async function ask(page, { product, city }, script) {
  await installStubModel(page, { shops: ["volta_audio", "northbeam_electronics"], answer: "Two shops made firm offers.", ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption(city);
  await page.getByRole("button", { name: "Find firm offers" }).click();
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < 2; shop += 1) await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  // The two asked shops, and Corner Gadget as "not asked" (unasked-shop.spec.js).
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

async function expectRefused(page, reason, note) {
  for (const origin of [VOLTA, NORTHBEAM]) {
    const row = page.locator(`#results-rows tr[data-shop="${origin}"]`);
    await expect(row).toHaveAttribute("data-state", "unconfirmed");
    await expect(row).toHaveAttribute("data-reason", reason);
    await expect(row.locator('[data-cell="note"]')).toHaveText(note);
    await expect(row.locator('[data-cell="price"]')).toHaveText("—");
    await expect(row.getByRole("button", { name: "Reserve" })).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeDisabled();
}

test("a signed offer for another delivery city is not confirmed", async ({ page }) => {
  await ask(page, { product: "Halo H3", city: "Kyiv" }, { product: "Halo H3", city: "Warsaw" });
  await expectRefused(page, "city_mismatch", "The shop's signed offer is for another delivery city.");
});

test("a signed offer for another item is not confirmed", async ({ page }) => {
  await ask(page, { product: "Ember ANC 700", city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" });
  await expectRefused(page, "item_mismatch", "The shop's signed offer is for an item that does not match your product.");
});

test("the same city and the same item, written another way, stay confirmed", async ({ page }) => {
  await ask(page, { product: "halo h3 headphones", city: "Warsaw" }, { product: "Halo H3", city: "Warsaw" });
  for (const origin of [VOLTA, NORTHBEAM]) {
    await expect(page.locator(`#results-rows tr[data-shop="${origin}"]`)).toHaveAttribute("data-state", "confirmed");
  }
});

// A message that the buyer types in the chat, without the form.
async function chat(page, text, script) {
  await installStubModel(page, { shops: ["volta_audio"], product: "Halo H3", answer: "One shop made a firm offer.", ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.locator("#ns-input").fill(text);
  await page.locator("#ns-send").click();
  await page.locator("#agent-app .ns-consent").getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  // The message names no shop, so the two shops that the assistant did not ask show too.
  await expect(page.locator('#results-rows tr[data-reason="not_asked"]')).toHaveCount(2);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  return page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
}

test("a city in a chat message counts too", async ({ page }) => {
  const row = await chat(page, "Find a firm offer for Halo H3 delivered to Kyiv.", { city: "Warsaw" });
  await expect(row).toHaveAttribute("data-reason", "city_mismatch");
});

test("a chat message without a city shows what the shop signed", async ({ page }) => {
  const row = await chat(page, "Find a firm offer for Halo H3.", { city: "Warsaw" });
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(row.locator(".signed-for")).toHaveText("Signed for Halo H3, delivery to Warsaw.");
  await expect(page.locator("#results-heading")).toHaveText("Your request");
});

test("a row names the signed item when it is not exactly the product of the form", async ({ page }) => {
  await ask(page, { product: "headphones", city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" });
  await expect(page.locator(`#results-rows tr[data-shop="${VOLTA}"] .signed-for`)).toHaveText("Signed for Halo H3.");
  await ask(page, { product: "halo h3", city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" });
  await expect(page.locator(".signed-for")).toHaveCount(0);
});

test("a chat message after the form does not keep the city of the form", async ({ page }) => {
  await ask(page, { product: "Halo H3", city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" });
  await page.locator("#ns-input").fill("Find a firm offer for Halo H3 delivered to Warsaw.");
  // The shop agents still ask for Kyiv: now that is the wrong city.
  await page.locator("#ns-send").click();
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < 2; shop += 1) await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expectRefused(page, "city_mismatch", "The shop's signed offer is for another delivery city.");
});

test("the model gets the reason", async ({ page }) => {
  await ask(page, { product: "Halo H3", city: "Kyiv" }, { product: "Halo H3", city: "Warsaw" });
  const explainer = page.stubPrompts.map((prompt) => JSON.stringify(prompt)).filter((text) => text.includes("city_mismatch"));
  expect(explainer.length).toBeGreaterThan(0);
});

test("round 2: an option set for another city does not replace the row", async ({ page }) => {
  await ask(page, { product: "Halo H3", city: "Kyiv" }, { product: "Halo H3", city: "Kyiv" });
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  const ref = await row.getAttribute("data-ref");
  await page.unroute("**/v1/chat/completions");
  await installStubModel(page, { shops: ["volta_audio", "northbeam_electronics"], answer: "Two shops made firm offers.", product: "Halo H3", city: "Warsaw" });
  await page.locator("#options-button").click();
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < 2; shop += 1) await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expect(page.locator("#results-status")).toContainText("No checked delivery options from Volta Audio");
  await expect(row).toHaveAttribute("data-ref", ref);
});
