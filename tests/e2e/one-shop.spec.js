// End-to-end tests on one shop (Volta Audio) with the scripted model (stub-model.js).
// "npm run dev" must run. The model router requests never leave the browser: the stub
// answers them.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
// Values that are too long to occur in a prompt by chance (prompts hold UUIDs and times).
const DEADLINE = "2027-03-17";
const MAX_PRICE = "7308154";

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push({ text: message.text(), url: message.location()?.url ?? "" });
  });
  page.on("pageerror", (error) => errors.push({ text: String(error), url: "" }));
  return errors;
}

// Fill the form and send it. The deadline and the maximum price are the sentinel values.
async function submitForm(page) {
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByLabel("Needed by", { exact: true }).fill(DEADLINE);
  await page.getByLabel("Maximum price, EUR").fill(MAX_PRICE);
  await page.getByRole("button", { name: "Find firm offers" }).click();
}

// The turn is over when the runtime shows its Send button again.
async function waitForTurnEnd(page) {
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

// Open the page with the stub model, send the form, answer the Volta Audio card with
// this button and wait for the answer. Return the result row of Volta Audio.
async function askOneShop(page, script = {}, button = "Allow") {
  // One shop: the main agent calls only Volta Audio (three-shops.spec.js covers all shops).
  await installStubModel(page, { shops: ["volta_audio"], ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await submitForm(page);
  const card = page.locator("#agent-app .ns-consent").filter({ hasText: "Volta Audio" });
  await card.getByRole("button", { name: button, exact: true }).click();
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toBeVisible();
  await waitForTurnEnd(page);
  return row;
}

// Read the signed offer with this ref from the Volta Audio bridge, as a second reader.
async function readOffer(page, ref) {
  return page.evaluate(async ([volta, offerRef]) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${volta}/bridge/action-bridge.html`, "Volta Audio");
    await client.connect();
    try {
      return await client.request("execute", { name: "get_offer", args: { ref: offerRef }, requestId: crypto.randomUUID() });
    } finally {
      client.dispose();
    }
  }, [VOLTA, ref]);
}

test("one shop: consent, confirmed row with price and date from the signed offer", async ({ page }) => {
  const row = await askOneShop(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  const ref = await row.getAttribute("data-ref");
  const { statement } = await readOffer(page, ref);
  expect(statement.shop).toBe(VOLTA);
  expect(statement.item.id).toBe("sx-200");
  await expect(row.locator('[data-cell="delivery"]')).toHaveAttribute("data-date", statement.delivery_date);
  await expect(row.locator('[data-cell="state"]')).toHaveText("Confirmed");
});

test("price in the table equals statement.price.amount_minor / 100", async ({ page }) => {
  const row = await askOneShop(page);
  const ref = await row.getAttribute("data-ref");
  const { statement } = await readOffer(page, ref);
  const price = row.locator('[data-cell="price"]');
  await expect(price).toHaveAttribute("data-amount-minor", String(statement.price.amount_minor));
  const expected = new Intl.NumberFormat("en-IE", { style: "currency", currency: statement.price.currency })
    .format(statement.price.amount_minor / 100);
  await expect(price).toHaveText(expected);
});

test("corrupted ref gives unconfirmed with reason offer_not_found", async ({ page }) => {
  const errors = watchConsole(page);
  let corrupted = null;
  const row = await askOneShop(page, {
    corruptRef: (ref) => {
      const last = ref.at(-1);
      const other = ALPHABET[(ALPHABET.indexOf(last) + 1) % ALPHABET.length];
      corrupted = ref.slice(0, -1) + other;
      return corrupted;
    },
  });
  await expect(row).toHaveAttribute("data-state", "unconfirmed");
  await expect(row).toHaveAttribute("data-reason", "offer_not_found");
  await expect(row.locator('[data-cell="price"]')).toHaveText("—");
  // The shop answers 404 for an unknown ref, and the browser logs it. Only that line is expected.
  const unexpected = errors.filter((error) => !(error.text.includes("404") && error.url === `${VOLTA}/api/offers/${corrupted}`));
  expect(unexpected).toEqual([]);
});

test("a ref that the main agent does not carry to check_offers gives unconfirmed, with no read from the shop", async ({ page }) => {
  const offerReads = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${VOLTA}/api/offers/`) && request.method() === "GET") offerReads.push(request.url());
  });
  const row = await askOneShop(page, { carryRefs: () => [] });
  await expect(row).toHaveAttribute("data-state", "unconfirmed");
  await expect(row).toHaveAttribute("data-reason", "offer_not_found");
  expect(offerReads).toEqual([]);
});

test('ref written as "Offer code: 7kq2-mxra" is accepted', async ({ page }) => {
  const row = await askOneShop(page, {
    offerLine: (ref) => `Offer code: ${ref.slice(0, 4).toLowerCase()}-${ref.slice(4).toLowerCase()}`,
  });
  await expect(row).toHaveAttribute("data-state", "confirmed");
});

test("no captured model prompt contains the buyer's deadline or max price", async ({ page }) => {
  const shopRequests = [];
  page.on("request", (request) => {
    if (request.url().startsWith(VOLTA)) shopRequests.push(`${request.url()} ${request.postData() ?? ""}`);
  });
  await askOneShop(page);
  const prompts = JSON.stringify(page.stubPrompts);
  // The stub saw all three agents: the main agent, the shop agent and offer_explainer.
  expect(prompts).toContain("website_check_offers");
  expect(prompts).toContain("website_request_offer");
  expect(prompts).toContain("offer_explainer");
  for (const secret of [DEADLINE, MAX_PRICE]) {
    expect(prompts).not.toContain(secret);
    for (const request of shopRequests) expect(request).not.toContain(secret);
  }
  expect(shopRequests.length).toBeGreaterThan(0);
});

test("console has no errors", async ({ page }) => {
  const errors = watchConsole(page);
  const row = await askOneShop(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  expect(errors).toEqual([]);
});

test("a chat message that asks no shop keeps the result table", async ({ page }) => {
  const row = await askOneShop(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  const ref = await row.getAttribute("data-ref");
  await page.locator("#ns-input").fill("Thank you");
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-msgs .ns-msg.bot").last()).toHaveText("You are welcome.");
  await waitForTurnEnd(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(row).toHaveAttribute("data-ref", ref);
});

test("a check_offers call in the step that calls the shops still gives the allowed shop a row", async ({ page }) => {
  const row = await askOneShop(page, { checkWithShops: true });
  await expect(row).toHaveAttribute("data-state", "unconfirmed");
  await expect(row).toHaveAttribute("data-reason", "offer_not_found");
});

test('after "Always allow", a second request gets a new confirmed offer, and the old ref does not confirm', async ({ page }) => {
  const carried = [];
  const row = await askOneShop(page, {
    // Message 1 carries its own refs. Message 2 carries the refs of message 1.
    carryRefs: (refs) => {
      carried.push(refs);
      return carried.length === 1 ? refs : carried[0];
    },
  }, "Always allow");
  await expect(row).toHaveAttribute("data-state", "confirmed");
  const firstRef = await row.getAttribute("data-ref");

  await submitForm(page);
  await waitForTurnEnd(page);
  // No new card: "Always allow" covers the second request.
  await expect(page.locator("#agent-app .ns-consent")).toHaveCount(1);
  expect(carried).toHaveLength(2);
  expect(carried[1][0]).not.toContain(firstRef);
  await expect(row).toHaveAttribute("data-state", "unconfirmed");
  await expect(row).toHaveAttribute("data-reason", "offer_not_found");
});

test('after "Always allow", a second request without a card gives a new confirmed offer', async ({ page }) => {
  const row = await askOneShop(page, {}, "Always allow");
  const firstRef = await row.getAttribute("data-ref");
  await submitForm(page);
  await waitForTurnEnd(page);
  await expect(page.locator("#agent-app .ns-consent")).toHaveCount(1);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(row).not.toHaveAttribute("data-ref", firstRef);
});

test("a message that calls only check_offers and asks no shop keeps the result table", async ({ page }) => {
  const row = await askOneShop(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await page.locator("#ns-input").fill("Please check the offers again");
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-msgs .ns-msg.bot").last()).toHaveText("I checked the offers again.");
  await waitForTurnEnd(page);
  await expect(row).toHaveAttribute("data-state", "confirmed");
});
