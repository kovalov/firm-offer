// End-to-end tests: a shop that gave no offer code gets the reason that its own code gives.
// "not_sold" comes from the catalog search of the shop, never from the text of its agent.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// Demo data: only Volta Audio sells Echo Mini. Northbeam Electronics and Corner Gadget have
// Pulse Mini Speaker, which their search gives as a near item.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const NOT_SOLD = "The shop does not sell this product. Its catalog has no item with this name.";

const row = (page, origin) => page.locator(`#results-rows tr[data-shop="${origin}"]`);

// Send the form, or a chat message when text is given. Allow each of the three shops.
async function ask(page, { product, text }, script = {}) {
  await installStubModel(page, { product, ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  if (text) {
    await page.locator("#ns-input").fill(text);
    await page.locator("#ns-send").click();
  } else {
    await page.getByLabel("Product").fill(product);
    await page.getByLabel("Delivery city").selectOption("Kyiv");
    await page.getByRole("button", { name: "Find firm offers" }).click();
  }
  const card = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < 3; shop += 1) await card.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
}

async function expectReason(page, origin, reason, note) {
  await expect(row(page, origin)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, origin)).toHaveAttribute("data-reason", reason);
  await expect(row(page, origin).locator('[data-cell="note"]')).toHaveText(note);
  await expect(row(page, origin).locator('[data-cell="price"]')).toHaveText("—");
  await expect(row(page, origin).getByRole("button", { name: "Reserve" })).toHaveCount(0);
}

test("a product that no shop has: each row says that the shop does not sell it", async ({ page }) => {
  // The answer has a price that no shop signed, so the summary of the page replaces it.
  await ask(page, { product: "Zephyr Q9" }, { answer: "It costs €99." });
  for (const origin of [VOLTA, NORTHBEAM, CORNER]) await expectReason(page, origin, "not_sold", NOT_SOLD);
  await expect(page.locator("#results-explanation")).toContainText("Volta Audio (the shop does not sell this product)");
  // The page's agent gets the reason too.
  expect(JSON.stringify(page.stubPrompts)).toContain("not_sold");
});

test("a shop with only a near item does not sell the product, and a shop that has it is confirmed", async ({ page }) => {
  await ask(page, { product: "Echo Mini" }, { shopReply: (ref) => (ref ? `OFFER: ${ref}` : "We do not sell it.") });
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expectReason(page, CORNER, "not_sold", NOT_SOLD);
});

test("the text of an agent does not make a shop not_sold: the shop has the product", async ({ page }) => {
  await ask(page, { product: "Halo H3" }, { shopReply: () => "This shop does not sell this product." });
  for (const origin of [VOLTA, NORTHBEAM, CORNER]) await expectReason(page, origin, "no_offer_ref", "The shop gave no signed offer.");
});

test("a catalog that does not answer keeps the reason no_offer_ref", async ({ page, context }) => {
  // The page reads the Corner Gadget catalog after its agent did. Only the second read fails.
  let reads = 0;
  await context.route(`${CORNER}/catalog.json`, (route) => {
    reads += 1;
    return reads === 1 ? route.continue() : route.abort("connectionreset");
  });
  await ask(page, { product: "Zephyr Q9" });
  expect(reads).toBeGreaterThan(1);
  await expectReason(page, CORNER, "no_offer_ref", "The shop gave no signed offer.");
  await expectReason(page, VOLTA, "not_sold", NOT_SOLD);
});

test("a message typed in the chat gives no product to compare, so the reason stays no_offer_ref", async ({ page }) => {
  await ask(page, { product: "Zephyr Q9", text: "Find a firm offer for Zephyr Q9 delivered to Kyiv." });
  await expectReason(page, CORNER, "no_offer_ref", "The shop gave no signed offer.");
});

test("the refusal code of a shop's action becomes the reason of its row", async ({ page, context }) => {
  // Volta's own module answers as a shop over its request limit.
  await context.route(`${VOLTA}/offer-actions.js`, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /async function requestOffer\(input\) \{/,
      '$& return { ok: false, reason: "Too many requests. Try again later.", code: "too_many_requests" };',
    );
    await route.fulfill({ response, body });
  });
  await ask(page, { product: "Halo H3" });
  await expectReason(page, VOLTA, "too_many_requests", "The shop got too many requests from you. Try again later.");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "confirmed");
});
