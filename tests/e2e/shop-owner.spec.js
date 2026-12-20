// End-to-end test of the last-unit scenario for one person, with the scripted model
// (stub-model.js). The person sets the stock of the demo item on the page of Volta Audio
// ("Shop owner (demo)"), then is both buyers in two tabs. These are the steps of the README.
// "npm run dev -- --env test" must run.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const API = "http://localhost:8788";
const ECHO = "Echo Mini (demo: last unit)";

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

// Open the address of the README in this tab, ask for the offer and record the promise.
async function buyer(page) {
  await installStubModel(page, { product: "Echo Mini" });
  await page.goto("/?product=Echo+Mini&city=Kyiv");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  for (const [shop, decision] of [["Volta Audio", "Allow"], ["Northbeam Electronics", "Decline"], ["Corner Gadget", "Decline"]]) {
    await page.locator("#agent-app .ns-consent").filter({ hasText: shop }).getByRole("button", { name: decision, exact: true }).click();
  }
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await page.locator("#ledger-record").click();
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-status")).toHaveText("1 promise recorded in the public ledger.");
  return row;
}

async function reserve(page, row) {
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await Promise.race([popup.waitForEvent("close"), popup.getByRole("alert").waitFor()]);
  if (!popup.isClosed()) await popup.close();
}

test("one person sets the stock to 1, takes two offers, reserves both and gets a signed broken", async ({ page, context }) => {
  const errors = watchConsole(page);
  const before = await ledgerOf(page.request);

  await page.goto(VOLTA);
  const owner = page.getByRole("region", { name: "Shop owner (demo)" });
  const tile = page.locator("#catalog-rows tr").filter({ hasText: ECHO });
  await owner.getByRole("button", { name: "0 units" }).click();
  await expect(tile).toContainText("Out of stock");
  await owner.getByRole("button", { name: "1 unit" }).click();
  await expect(owner.getByRole("status")).toContainText("Echo Mini now has 1 unit that a buyer can reserve.");
  await expect(tile).toContainText("In stock");
  // The change is in the public ledger, apart from the promises.
  const link = owner.getByRole("link", { name: /entry \d+ of the public ledger/ });
  const { entries } = await (await page.request.get(await link.getAttribute("href"))).json();
  expect(entries[0].body).toMatchObject({ type: "demo_stock_change", shop: VOLTA, item_id: "echo-mini", stock: 1, source: "demo-owner" });
  await expect(owner.getByRole("link", { name: "ask for Echo Mini on Firm Offer" })).toHaveAttribute("href", `${API}/?product=Echo+Mini&city=Kyiv`);

  const first = await context.newPage();
  const second = await context.newPage();
  const firstRow = await buyer(first);
  const secondRow = await buyer(second);
  await reserve(first, firstRow);
  await expect(first.locator("#ledger-status")).toContainText("kept");
  await reserve(second, secondRow);
  await expect(second.locator("#ledger-status")).toContainText("broken: the shop refused the reservation while its offer was valid");

  // Echo Mini is a demo item: only the demo counts change.
  const after = await ledgerOf(page.request);
  expect([after.count, after.kept, after.broken]).toEqual([before.count, before.kept, before.broken]);
  expect(after.demo).toEqual({ count: before.demo.count + 2, kept: before.demo.kept + 1, broken: before.demo.broken + 1 });
  expect(errors).toEqual([]);
});

test("the page says when there are too many changes", async ({ page }) => {
  await page.route("**/api/demo/stock", (route) => route.fulfill({ status: 429, headers: { "retry-after": "60" }, contentType: "application/json", body: '{"error":"too_many_changes"}' }));
  await page.goto(VOLTA);
  const owner = page.getByRole("region", { name: "Shop owner (demo)" });
  await owner.getByRole("button", { name: "5 units" }).click();
  await expect(owner.getByRole("status")).toHaveText("Too many changes. Wait one minute, then try again.");
});

test("the page does not claim more than it knows when the ledger or the shop does not answer", async ({ page }) => {
  const owner = page.getByRole("region", { name: "Shop owner (demo)" });
  await page.route("**/api/demo/stock", (route) => route.fulfill({ json: { item_id: "echo-mini", stock: 5, source: "demo-owner", change: {}, ledger: { recorded: false, error: "ledger_unavailable" } } }));
  await page.goto(VOLTA);
  await owner.getByRole("button", { name: "5 units" }).click();
  await expect(owner.getByRole("status")).toContainText("The public ledger did not confirm this change.");
  await page.unroute("**/api/demo/stock");
  await page.route("**/api/demo/stock", (route) => route.abort());
  await owner.getByRole("button", { name: "1 unit" }).click();
  await expect(owner.getByRole("status")).toHaveText("The shop did not confirm the change. Look at the stock in the catalog, then try again.");
});

test("only Volta Audio has the panel", async ({ page }) => {
  for (const origin of ["http://127.0.0.1:8792", "http://127.0.0.1:8793"]) {
    await page.goto(origin);
    await expect(page.locator("#catalog-rows tr").first()).toBeVisible();
    await expect(page.getByRole("region", { name: "Shop owner (demo)" })).toHaveCount(0);
  }
  const response = await page.request.post("http://127.0.0.1:8792/api/demo/stock", { data: { item_id: "echo-mini", stock: 1 } });
  expect(response.status()).toBe(404);
});
