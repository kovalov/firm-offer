// End-to-end tests of "Report a delivery (demo)", with the scripted model (stub-model.js): the
// buyer reserves an Echo Mini on the Firm Offer page, follows the link of the row to the page
// of Volta Audio, and the public ledger compares the reported day with the promised date.
// "npm run dev -- --env test" must run.

import { test, expect } from "@playwright/test";
import { reputationLines } from "../../sites/compare/src/reputation.js";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const API = "http://localhost:8788";

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

async function ledgerOf(request) {
  return (await request.get(`${API}/ledger/promises?shop=${encodeURIComponent(VOLTA)}`)).json();
}

async function reservedRow(page, product) {
  await installStubModel(page, { product });
  await page.goto(`/?product=${encodeURIComponent(product)}&city=Kyiv`);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  for (const [shop, decision] of [["Volta Audio", "Allow"], ["Northbeam Electronics", "Decline"], ["Corner Gadget", "Decline"]]) {
    await page.locator("#agent-app .ns-consent").filter({ hasText: shop }).getByRole("button", { name: decision, exact: true }).click();
  }
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#ns-send")).toHaveText("Send");
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await expect(row).toHaveAttribute("data-reserved", /^RSV-/);
  return row;
}

const setStock = (request, stock) => request.post(`${VOLTA}/api/demo/stock`, { data: { item_id: "echo-mini", stock } });

// The other tests expect the stock of the catalog: one unit.
test.afterAll(async ({ request }) => {
  expect((await setStock(request, 1)).status()).toBe(200);
});

test("the buyer of a demo item reports a late delivery, and the ledger compares the dates", async ({ page }) => {
  const errors = watchConsole(page);
  expect((await setStock(page.request, 5)).status()).toBe(200);
  const before = await ledgerOf(page.request);
  const row = await reservedRow(page, "Echo Mini");
  const ref = await row.getAttribute("data-ref");

  const shopEvent = page.waitForEvent("popup");
  await row.getByRole("link", { name: "Report the delivery (demo)" }).click();
  const shop = await shopEvent;
  const shopErrors = watchConsole(shop);
  await expect(shop.getByLabel("Offer code")).toHaveValue(ref);
  const status = shop.locator("#delivery-status");

  // The promise is not in the ledger yet: the page says what to do.
  await shop.getByRole("button", { name: "Delivered 2 days late" }).click();
  await expect(status).toContainText("This is late. The ledger does not have this promise yet.");
  await page.locator("#ledger-record").click();
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-status")).toContainText("1 promise recorded in the public ledger.");

  // The first report is final: the other button sends the same report.
  await shop.getByRole("button", { name: "Delivered on the promised day" }).click();
  await expect(status).toContainText("This offer already has a report, and the first report is final");
  await expect(status).toContainText("This is late.");
  const href = await status.getByRole("link", { name: /entry \d+ of the public ledger/ }).getAttribute("href");
  const { entries } = await (await page.request.get(href)).json();
  expect(entries[0].body).toMatchObject({ type: "delivery", shop: VOLTA, source: "demo-owner" });

  const after = await ledgerOf(page.request);
  expect(after.delivery).toEqual({ ...before.delivery, demo: { ...before.delivery.demo, late: before.delivery.demo.late + 1 } });
  expect(after.demo.kept).toBe(before.demo.kept + 1);

  // The buyer comes back to the first tab: the row reads the counts again.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const lines = reputationLines({ status: "ok", ...after });
  expect(lines.demo).toContain("delivery reported by the shop:");
  await expect(row.locator(".ledger-demo")).toHaveText(lines.demo);
  expect(errors).toEqual([]);
  expect(shopErrors).toEqual([]);
});

test("another item has no delivery link", async ({ page }) => {
  const row = await reservedRow(page, "Halo H3");
  await expect(row.locator('[data-cell="reserve"]')).toContainText("Reserved: RSV-");
  await expect(row.locator(".delivery-link")).toHaveCount(0);
});

test("the page of the shop explains a wrong code and shows no codes of other visitors", async ({ page }) => {
  await page.goto(VOLTA);
  const input = page.getByLabel("Offer code");
  await expect(input).toHaveValue("");
  await input.fill("zzzz-zzzz");
  await page.getByRole("button", { name: "Delivered on the promised day" }).click();
  await expect(page.locator("#delivery-status")).toHaveText("Volta Audio has no offer with this code.");
  await input.fill("abc");
  await page.getByRole("button", { name: "Delivered 2 days late" }).click();
  await expect(page.locator("#delivery-status")).toHaveText("This is not an offer code. A code has 8 letters and digits.");
});
