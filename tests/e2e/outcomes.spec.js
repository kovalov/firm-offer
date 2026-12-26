// End-to-end tests of the signed stock outcomes, with the scripted model (stub-model.js).
// "npm run dev -- --env test" must run. Volta Audio has one unit of "Echo Mini (demo: last
// unit)". The first test holds that unit for 15 minutes, and the second test holds one unit
// of Halo H3, so one dev server takes one run of this file in 15 minutes. Restart dev before
// a second run.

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
  const response = await request.get(`${API}/ledger/promises?shop=${encodeURIComponent(VOLTA)}`);
  expect(response.status()).toBe(200);
  return response.json();
}

// Ask Volta Audio for a firm offer of this product on a page of its own. Return the row.
async function offerRow(page, product) {
  await installStubModel(page, { shops: ["volta_audio"], product });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Search" }).click();
  await page.locator("#agent-app .ns-consent").filter({ hasText: "Volta Audio" })
    .getByRole("button", { name: "Allow", exact: true }).click();
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#ns-send")).toHaveText("Send");
  return row;
}

async function record(page) {
  await page.locator("#ledger-record").click();
  await page.locator("#ledger-confirm").click();
}

// Click Reserve and Confirm in the shop's window. Return when the window closed.
async function reserve(page, row, { closeWithBrowser = false } = {}) {
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  if (closeWithBrowser) {
    // Wait for the shop's answer, then close the window with the browser, not with "Close".
    await Promise.race([popup.waitForEvent("close"), popup.getByRole("alert").waitFor()]);
    if (!popup.isClosed()) await popup.close();
  }
  if (!popup.isClosed()) await popup.waitForEvent("close");
}

test("two buyers, one unit: the demo item gets one kept and one broken, counted as demo data", async ({ page, context }) => {
  const errors = watchConsole(page);
  const before = await ledgerOf(page.request);
  const second = await context.newPage();
  const secondErrors = watchConsole(second);

  // Both buyers get a firm offer for the last unit: an offer does not hold the item.
  const firstRow = await offerRow(page, "Echo Mini");
  const secondRow = await offerRow(second, "Echo Mini");
  await expect(firstRow.locator('[data-cell="price"]')).toContainText("79");
  await record(page);
  await expect(page.locator("#ledger-status")).toHaveText("1 promise recorded in the public ledger.");
  await record(second);
  await expect(second.locator("#ledger-status")).toHaveText("1 promise recorded in the public ledger.");

  // The first buyer reserves the unit: the shop signs a reservation, and the ledger sets kept.
  await reserve(page, firstRow);
  await expect(firstRow).toHaveAttribute("data-reserved", /^RSV-/);
  await expect(page.locator("#ledger-status")).toHaveText(
    "The shop's signed answer set the stock outcome in the ledger: kept: the shop held the item for you.",
  );

  // The page checked the signed answer with the key file of the shop.
  await expect(firstRow.locator('.reserve-note[data-status="unsigned"]')).toHaveCount(0);

  // The second buyer gets the shop's signed refusal and closes the window with the browser.
  await reserve(second, secondRow, { closeWithBrowser: true });
  await expect(secondRow.locator(".reserve-note")).toHaveAttribute("data-status", "out_of_stock");
  await expect(secondRow).toHaveAttribute("data-refused", "out_of_stock");
  await expect(second.locator("#ledger-status")).toHaveText(
    "The shop's signed answer set the stock outcome in the ledger: broken: the shop refused the reservation while its offer was valid.",
  );

  const after = await ledgerOf(page.request);
  // Echo Mini is a demo item (DEMO_ITEMS of the Worker): its promises and outcomes count as demo data.
  expect({ count: after.count, kept: after.kept, broken: after.broken }).toEqual({ count: before.count, kept: before.kept, broken: before.broken });
  expect(after.demo).toEqual({ count: before.demo.count + 2, kept: before.demo.kept + 1, broken: before.demo.broken + 1 });
  // The cell shows the signed outcomes apart from the demo data (reputation.js).
  const lines = reputationLines({ status: "ok", ...after });
  expect(lines.demo).toContain(`${after.demo.count} promises, ${after.demo.kept} kept, ${after.demo.broken} broken`);
  await expect(secondRow.locator(".ledger-count")).toHaveText(lines.signed);
  await expect(secondRow.locator(".ledger-demo")).toHaveText(lines.demo);
  expect(errors).toEqual([]);
  expect(secondErrors).toEqual([]);
});

test("a buyer who reserves first and records later still sends the signed answer", async ({ page }) => {
  const errors = watchConsole(page);
  const before = await ledgerOf(page.request);
  const row = await offerRow(page, "Halo H3");
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-reserved", /^RSV-/);
  await expect(page.locator("#ledger-status")).toHaveText("Record the promise to send the shop's signed answer to the ledger.");
  await record(page);
  await expect(page.locator("#ledger-status")).toHaveText(
    "1 promise recorded in the public ledger. The shop's signed answer set the stock outcome in the ledger: kept: the shop held the item for you.",
  );
  const after = await ledgerOf(page.request);
  expect(after.kept).toBe(before.kept + 1);
  expect(errors).toEqual([]);
});

test("the page says in words why the ledger did not take a signed answer", async ({ page }) => {
  await page.route("**/ledger/answers", (route) => route.fulfill({ status: 422, json: { error: "bad_answer_time" } }));
  const row = await offerRow(page, "Halo H3");
  await record(page);
  await expect(page.locator("#ledger-status")).toHaveText("1 promise recorded in the public ledger.");
  await reserve(page, row);
  await expect(page.locator("#ledger-status")).toHaveText(
    "The ledger did not take the shop's signed answer: the time of the answer does not fit the offer in the ledger.",
  );
});

for (const order of ["records first", "reserves first"]) {
  test(`the shop's signed answer reaches the ledger also when the ledger has other terms for the code: the buyer ${order}`, async ({ page }) => {
    // The ledger decides by the terms that it recorded. The promise goes into the real ledger. The test only adds the mark
    // for other terms to the reply, because no test shop signs one code twice.
    await page.route("**/ledger/promises", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch();
      return route.fulfill({ status: 200, json: { ...(await response.json()), duplicate: true, other_terms: true } });
    });
    const conflict = "Volta Audio also signed this offer code with other terms. The ledger keeps the terms that it recorded first, not the terms of your offer.";
    const kept = "The shop's signed answer set the stock outcome in the ledger: kept: the shop held the item for you. This outcome is for the terms in the ledger.";
    const before = await ledgerOf(page.request);
    const row = await offerRow(page, "Halo H3");
    if (order === "records first") {
      await record(page);
      await expect(page.locator("#ledger-status")).toHaveText(conflict);
      await reserve(page, row);
    } else {
      await reserve(page, row);
      await expect(row).toHaveAttribute("data-reserved", /^RSV-/);
      await record(page);
    }
    await expect(page.locator("#ledger-status")).toHaveText(`${conflict} ${kept}`);
    await expect(row).not.toHaveAttribute("data-recorded", "true");
    expect((await ledgerOf(page.request)).kept).toBe(before.kept + 1);
  });
}

test("the ledger cell shows demo data apart from the signed counts", async ({ page }) => {
  const errors = watchConsole(page);
  // The seeded demo records belong to the production shop origins, so this test gives the
  // page a ledger answer for Volta Audio with demo records.
  await page.route(`${API}/ledger/promises?shop=${encodeURIComponent(VOLTA)}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ shop: VOLTA, count: 3, kept: 1, broken: 1, overdue: 0, demo: { count: 5, kept: 4, broken: 1 }, promises: [] }),
    }),
  );
  const row = await offerRow(page, "Sonar SX-200");
  await expect(row.locator(".ledger-count")).toHaveText("3 promises: 1 kept, 1 broken, 1 open");
  await expect(row.locator(".ledger-demo")).toHaveText("Demo data, not counted above: 5 promises, 4 kept, 1 broken");
  await expect(page.locator("#ledger-demo-note")).toContainText('Records marked "demo data" are promises for a demo item, such as "Echo Mini (demo: last unit)", or records that the operator added.');
  expect(errors).toEqual([]);
});

test("the ledger cell shows overdue promises apart from kept and broken", async ({ page }) => {
  const errors = watchConsole(page);
  const answers = [
    [{ count: 5, kept: 1, broken: 1, overdue: 2 }, "5 promises: 1 kept, 1 broken, 1 open, 2 overdue (no reported outcome)"],
    [{ count: 2, kept: 0, broken: 0, overdue: 2 }, "2 promises: 0 kept, 0 broken, 0 open, 2 overdue (no reported outcome)"],
  ];
  let counts;
  await page.route(`${API}/ledger/promises?shop=${encodeURIComponent(VOLTA)}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        shop: VOLTA,
        ...counts,
        demo: { count: 0, kept: 0, broken: 0 },
        watchdog: { last_run_at: "2026-12-18T13:17:00.000Z" },
        promises: [],
      }),
    }),
  );
  for (const [answer, text] of answers) {
    counts = answer;
    const row = await offerRow(page, "Sonar SX-200");
    await expect(row.locator('[data-cell="ledger"]')).toHaveText(text);
  }
  await expect(page.locator("#ledger-demo-note")).toContainText(
    '"Overdue" means that the delivery date passed and nobody reported the outcome. It is not a broken promise.',
  );
  expect(errors).toEqual([]);
});

test("a reload does not lose the signed answer: the page offers to record it", async ({ page }) => {
  const errors = watchConsole(page);
  const before = await ledgerOf(page.request);
  const row = await offerRow(page, "Sonar SX-200");
  await reserve(page, row);
  await expect(row).toHaveAttribute("data-reserved", /^RSV-/);
  // The table shows the offer, so its own button records it.
  await expect(page.locator("#ledger-waiting")).toBeHidden();

  await page.reload();
  const notice = page.locator("#ledger-waiting");
  await expect(notice).toBeVisible();
  await expect(page.locator("#results")).toBeHidden();
  await notice.getByRole("button", { name: "Record it in the ledger" }).click();
  await expect(page.locator("#ledger-dialog-list li")).toHaveCount(1);
  await expect(page.locator("#ledger-dialog-list")).toContainText("Sonar SX-200");

  // The ledger does not answer: the page keeps the signed answer.
  const promises = `${API}/ledger/promises`;
  await page.route(promises, (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"ledger_unavailable"}' }));
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-waiting-status")).toHaveText(
    "Not recorded: Volta Audio: the ledger refused the record. The page keeps the shop's signed answer. Try again later.",
  );
  await page.unroute(promises);

  await notice.getByRole("button", { name: "Record it in the ledger" }).click();
  await page.locator("#ledger-confirm").click();
  await expect(page.locator("#ledger-waiting-status")).toHaveText(
    "1 promise recorded in the public ledger. The shop's signed answer set the stock outcome in the ledger: kept: the shop held the item for you.",
  );
  await expect(notice.getByRole("button")).toBeHidden();
  const after = await ledgerOf(page.request);
  expect({ count: after.count, kept: after.kept }).toEqual({ count: before.count + 1, kept: before.kept + 1 });
  // The other key says that the visitor opened the window of the assistant.
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual(["firm-offer:assistant"]);
  // The browser itself writes one line for the 503 of this test.
  expect(errors.filter((text) => !text.includes("503"))).toEqual([]);

  await page.reload();
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await expect(notice).toBeHidden();
});
