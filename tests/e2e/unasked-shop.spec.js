// End-to-end tests: a shop that the assistant did not ask still gets a row for a request from
// the form. In paid runs on 21.12.2026 the model gpt-oss-120b asked two of the three shops,
// and the page did not say that the third one was missing.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const NOTE = "The assistant did not ask this shop.";

const row = (page, origin) => page.locator(`#results-rows tr[data-shop="${origin}"]`);

async function open(page, script) {
  await installStubModel(page, { product: "Halo H3", ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
}

// Allow each card of the running message. Return when the message and its table are complete.
async function allowCards(page, cards) {
  const card = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < cards; shop += 1) await card.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

async function askFromForm(page, script, cards) {
  await open(page, script);
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await allowCards(page, cards);
}

async function expectNotAsked(page, origin) {
  await expect(row(page, origin)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, origin)).toHaveAttribute("data-reason", "not_asked");
  await expect(row(page, origin).locator('[data-cell="note"]')).toHaveText(NOTE);
  await expect(row(page, origin).locator('[data-cell="price"]')).toHaveText("—");
}

test("the assistant asks two of three shops: the third one shows as not confirmed", async ({ page, context }) => {
  const cornerRequests = [];
  context.on("request", (request) => {
    if (request.url().startsWith(CORNER)) cornerRequests.push(request.url());
  });
  await askFromForm(page, { shops: ["volta_audio", "northbeam_electronics"] }, 2);

  await expectNotAsked(page, CORNER);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#results-status")).toHaveText("2 shops checked. 1 shop not asked.");
  // The buyer gave no consent for this shop, so the page sends it no request.
  expect(cornerRequests).toEqual([]);
});

test("a signing shop that the assistant did not ask shows too, and the summary names it", async ({ page }) => {
  // The answer has a price that no shop signed, so the summary of the page replaces it.
  await askFromForm(page, { shops: ["volta_audio"], answer: "Volta Audio asks only €99." }, 1);

  await expectNotAsked(page, NORTHBEAM);
  await expectNotAsked(page, CORNER);
  await expect(page.locator("#results-explanation")).toContainText("Northbeam Electronics (the assistant did not ask this shop)");
});

test("the delivery options round adds no such row and changes none", async ({ page }) => {
  await askFromForm(page, { shops: ["volta_audio", "northbeam_electronics"] }, 2);
  await expectNotAsked(page, CORNER);

  await page.getByRole("button", { name: "Ask for delivery options" }).click();
  await allowCards(page, 2);
  await expect(row(page, VOLTA)).toHaveAttribute("data-options", "2");
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expectNotAsked(page, CORNER);
});

// Round 1 asks Volta Audio only. Round 2 then asks both signing shops.
async function optionsAfterOneShop(page) {
  await askFromForm(page, { shops: ["volta_audio"] }, 1);
  await expectNotAsked(page, NORTHBEAM);
  await page.unroute("**/v1/chat/completions");
  await installStubModel(page, { product: "Halo H3" });
  await page.getByRole("button", { name: "Ask for delivery options" }).click();
}

test("the delivery options round can confirm a shop that round 1 did not ask", async ({ page }) => {
  await optionsAfterOneShop(page);
  await allowCards(page, 2);
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-options", "3");
  await expectNotAsked(page, CORNER);
  // The page does not give its own finding to a model.
  expect(JSON.stringify(page.stubPrompts)).not.toContain("not_asked");
});

test("a shop that only the delivery options round asked does not stay as not asked", async ({ page }) => {
  await optionsAfterOneShop(page);
  const cards = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < 2; shop += 1) {
    const card = cards.first();
    const northbeam = (await card.textContent()).includes("Northbeam Electronics");
    await card.getByRole("button", { name: northbeam ? "Decline" : "Allow", exact: true }).click();
  }
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-reason", "consent_declined");
  await expect(page.locator("#results-status")).toContainText("2 shops checked. 1 shop not asked.");
});

test("the explanation cannot count a shop that the assistant did not ask", async ({ page }) => {
  await askFromForm(page, { shops: ["volta_audio", "northbeam_electronics"], answer: "I asked 3 shops, and all gave firm offers." }, 2);
  await expect(page.locator("#results-explanation")).toHaveAttribute("data-replaced", "true");
  await expect(page.locator("#results-explanation")).toContainText("Corner Gadget (the assistant did not ask this shop)");
});

test("the explanation cannot call a shop confirmed that the assistant did not ask", async ({ page }) => {
  await askFromForm(page, { shops: ["volta_audio", "northbeam_electronics"], answer: "Volta Audio and Corner Gadget are confirmed." }, 2);
  await expect(page.locator("#results-explanation")).toHaveAttribute("data-replaced", "true");
  await expect(page.locator("#results-explanation")).not.toContainText("are confirmed");
});

test("a shop that the buyer declined keeps its own reason", async ({ page }) => {
  await open(page, { shops: ["volta_audio", "northbeam_electronics"] });
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  const card = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") }).first();
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  await allowCards(page, 1);
  await expectNotAsked(page, CORNER);
  await expect(page.locator('#results-rows tr[data-reason="consent_declined"]')).toHaveCount(1);
});

test("a request that asks no shop draws no table", async ({ page }) => {
  await askFromForm(page, { shops: [], answer: "Which city?" }, 0);
  await expect(page.locator("#ns-msgs .ns-msg.bot").last()).toBeVisible();
  await expect(page.locator("#results")).toBeHidden();
});

test("a message typed in the chat can ask one shop only", async ({ page }) => {
  await open(page, { shops: ["volta_audio"] });
  await page.locator("#ns-input").fill("Find a firm offer for Halo H3 delivered to Kyiv at Volta Audio.");
  await page.locator("#ns-send").click();
  await allowCards(page, 1);
  await expect(page.locator('.layout[data-phase="answered"]')).toBeVisible();
  await expect(page.locator("#results-rows tr")).toHaveCount(1);
});
