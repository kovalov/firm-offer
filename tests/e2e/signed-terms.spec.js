// End-to-end tests for the parts of the page that depend on the terms of a signed offer or on
// the signed answer of a shop: another currency, an impossible delivery date, a refusal, a
// reservation without a signed answer, an offer that ends while the page is open, a price limit
// that is too large, and a ledger that refuses a large request.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// The page reads the offers of Volta Audio through its real bridge. The test signs them again
// with its own key and also serves the key file, so it can choose the terms and the answers.

import { test, expect } from "@playwright/test";
import { signAnswer, signStatement } from "../../shared/offer.js";
import { installStubModel } from "./stub-model.js";

const COMPARE = "http://localhost:8788";
const VOLTA = "http://127.0.0.1:8791";
const ID = "RSV-TEST2345";
const headers = { "access-control-allow-origin": "*" };

async function installShop(page, { terms = {}, reserve } = {}) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const { kty, crv, x } = jwk;
  const context = page.context();
  await context.route(`${VOLTA}/.well-known/firm-offer-key.json`, (route) => route.fulfill({ json: { keys: [{ kid: "k1", kty, crv, x }] }, headers }));
  await context.route(`${VOLTA}/api/offers/*`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const { statement } = await (await route.fetch()).json();
    return route.fulfill({ json: await signStatement({ ...statement, ...terms }, jwk, "k1"), headers });
  });
  if (!reserve) return;
  await context.route(`${VOLTA}/api/reservations`, async (route) => {
    const { ref } = route.request().postDataJSON();
    const sign = (answer) => signAnswer({ v: 1, ref, shop: VOLTA, answered_at: new Date().toISOString(), ...answer }, jwk, "k1");
    return route.fulfill(await reserve(sign));
  });
}

const refusal = (sign) => sign({ kind: "reservation_refused", reason: "out_of_stock" });

async function offerRow(page, { state = "confirmed", script = {} } = {}) {
  await installStubModel(page, { shops: ["volta_audio"], answer: "Volta Audio is confirmed.", ...script });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await page.locator("#agent-app .ns-consent").filter({ hasText: "Volta Audio" }).getByRole("button", { name: "Allow", exact: true }).click();
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", state);
  await expect(page.locator("#ns-send")).toHaveText("Send");
  return row;
}

async function reserve(page, row) {
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  if (!popup.isClosed()) await popup.waitForEvent("close");
}

const recordButton = (page) => page.getByRole("button", { name: "Record promises in the ledger" });

for (const [reason, terms, note] of [
  ["currency_mismatch", { price: { amount_minor: 18900, currency: "JPY" } }, "The shop signed a price in another currency. This page compares only prices in EUR."],
  ["delivery_before_offer", { delivery_date: "2026-01-12" }, "The shop signed a delivery date before the day of the offer, so the promise cannot be true."],
]) {
  test(`the table and the ledger button give one state: ${reason}`, async ({ page }) => {
    await installShop(page, { terms });
    const row = await offerRow(page, { state: "unconfirmed" });
    await expect(row).toHaveAttribute("data-reason", reason);
    await expect(row.locator('[data-cell="note"]')).toHaveText(note);
    await expect(recordButton(page)).toBeDisabled();
    // The rows that the model got have the same state.
    const prompts = JSON.stringify(page.stubPrompts);
    expect(prompts).toContain(reason);
  });
}

test("after a signed refusal the row says so, and the buyer can still record the promise", async ({ page }) => {
  await installShop(page, { reserve: async (sign) => ({ status: 409, json: { reason: "out_of_stock", answer: await refusal(sign) } }) });
  const row = await offerRow(page);
  await expect(page.locator("#results-explanation")).toContainText("Volta Audio is confirmed.");
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-refused", "out_of_stock");
  await expect(row.locator('[data-cell="state"]')).toHaveText("Confirmed, then refused");
  await expect(row).toHaveAttribute("data-group", "3");
  await expect(row.locator(".reserve-note")).toHaveText("The item is out of stock now. Nothing was reserved.");
  await expect(row.getByRole("button", { name: "Reserve" })).toHaveCount(0);
  await expect(page.locator("#results-explanation")).toContainText("Not confirmed: Volta Audio (the shop refused the reservation)");
  await expect(recordButton(page)).toBeEnabled();
});

test("a later message with the refused offer keeps the refusal, and the model cannot recommend the shop", async ({ page }) => {
  // The model gives the offer code of the first message again, in place of the new one.
  let first = null;
  const script = { corruptRef: (ref) => (first ??= ref), answer: "Volta Audio is the best choice." };
  await installShop(page, { reserve: async (sign) => ({ status: 409, json: { reason: "out_of_stock", answer: await refusal(sign) } }) });
  const row = await offerRow(page, { script });
  await expect(page.locator("#results-explanation")).toContainText("Volta Audio is the best choice.");
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-refused", "out_of_stock");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await expect(page.locator("#ns-send")).not.toHaveText("Send");
  const allow = page.locator("#agent-app .ns-consent-actions").getByRole("button", { name: "Allow", exact: true });
  await expect.poll(async () => (await allow.count()) > 0 || (await page.locator("#ns-send").textContent()) === "Send").toBe(true);
  if (await allow.count()) await allow.click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expect(row).toHaveAttribute("data-ref", first);
  await expect(row.locator('[data-cell="state"]')).toHaveText("Confirmed, then refused");
  await expect(page.locator("#results-explanation")).toContainText("Not confirmed: Volta Audio (the shop refused the reservation)");
  await expect(page.locator("#results-explanation")).not.toContainText("best choice");
});

test("a signed refusal wins over the word reserved", async ({ page }) => {
  await installShop(page, { reserve: async (sign) => ({ status: 201, json: { reservation_id: ID, answer: await refusal(sign) } }) });
  const row = await offerRow(page);
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-refused", "out_of_stock");
  await expect(row).not.toHaveAttribute("data-reserved", /.*/);
});

test("a reservation without a signed answer says that it is not signed", async ({ page }) => {
  await installShop(page, { reserve: async () => ({ status: 201, json: { reservation_id: ID } }) });
  const row = await offerRow(page);
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-reserved", ID);
  await expect(row.locator('[data-cell="reserve"]')).toHaveText(`Reserved: ${ID}The shop gave no signed answer that proves this reservation.`);
});

test("a price limit over the maximum of the form is refused, and no shop is asked", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Maximum price, EUR").fill("99999999999999");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  expect(await page.getByLabel("Maximum price, EUR").evaluate((input) => input.validity.rangeOverflow)).toBe(true);
  await expect(page.locator("#agent-app .ns-msg.user")).toHaveCount(0);
});

test("the ledger refuses the offer together with the answer for its size: the page sends them one after the other", async ({ page }) => {
  await installShop(page, { reserve: async (sign) => ({ status: 201, json: { reservation_id: ID, answer: await sign({ kind: "reservation", reservation_id: ID }) } }) });
  const sent = [];
  await page.route(`${COMPARE}/ledger/promises`, (route) => {
    const body = route.request().postDataJSON();
    sent.push(Object.keys(body));
    return body.answer
      ? route.fulfill({ status: 413, json: { error: "payload_too_large" }, headers })
      : route.fulfill({ status: 201, json: { id: 1 }, headers });
  });
  await page.route(`${COMPARE}/ledger/answers`, (route) => {
    sent.push(Object.keys(route.request().postDataJSON()));
    return route.fulfill({ status: 200, json: { outcome: "kept", changed: true }, headers });
  });
  const row = await offerRow(page);
  await reserve(page, row);
  await expect(row.locator('[data-cell="reserve"]')).not.toContainText("no signed answer");
  await recordButton(page).click();
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-status")).toHaveText(
    "1 promise recorded in the public ledger. The shop's signed answer set the stock outcome in the ledger: kept: the shop held the item for you.",
  );
  expect(sent).toEqual([["envelope", "answer"], ["envelope"], ["answer"]]);
});

test("an offer that is too large for the ledger has its own text", async ({ page }) => {
  await installShop(page);
  await page.route(`${COMPARE}/ledger/promises`, (route) => route.fulfill({ status: 413, json: { error: "payload_too_large" }, headers }));
  await offerRow(page);
  await recordButton(page).click();
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-status")).toHaveText("Not recorded: Volta Audio: the signed offer is larger than the ledger takes.");
});

async function checkPage(page, terms) {
  await installShop(page, { terms });
  await page.goto(`${COMPARE}/verify.html`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await page.getByRole("button", { name: "Get a new signed offer to try" }).click();
}

test("the check page changes its result when the offer ends", async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await checkPage(page, {});
  const result = page.locator("#verify-result");
  await expect(result).toHaveAttribute("data-state", "confirmed");
  await expect(result.locator("dt").filter({ hasText: "Checked at" })).toHaveCount(1);
  await page.clock.runFor(31 * 60_000);
  await expect(result).toHaveAttribute("data-state", "expired");
  await expect(page.locator("#verify-verdict")).toHaveText("Signature valid: the offer expired");
  // A forged offer after that keeps its own result.
  await page.locator("#forge-buttons button").first().click();
  await expect(result).toHaveAttribute("data-state", "unconfirmed");
  await page.clock.runFor(5_000);
  await expect(result).toHaveAttribute("data-state", "unconfirmed");
});

test("the check page does not confirm a delivery before the day of the offer", async ({ page }) => {
  await checkPage(page, { delivery_date: "2026-01-12" });
  await expect(page.locator("#verify-result")).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#verify-reason")).toHaveText("The signature is valid, but the shop signed a delivery date before the day of the offer. The promise cannot be true.");
  await expect(page.locator("#verify-details")).toContainText("2026-01-12");
});
