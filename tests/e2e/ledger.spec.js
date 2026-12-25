// End-to-end tests on the public promise ledger on the comparison page (Task 15), with the
// scripted model (stub-model.js).
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// The local D1 of the API Worker keeps its records between runs of dev. So the tests
// compare counts with a GET that they make before, never with a fixed number.
//
// Demo data: Halo H3 is in stock at Volta (EUR 149) and at Northbeam (EUR 145). Corner
// Gadget signs no offers. So a Halo H3 request gives two confirmed rows and one
// unconfirmed row.

import { test, expect } from "@playwright/test";
import { reputationLines } from "../../sites/compare/src/reputation.js";
import { installStubModel } from "./stub-model.js";

const COMPARE = "http://localhost:8788";
const API = "http://localhost:8788";
const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const SHOP_ORIGINS = [VOLTA, NORTHBEAM, CORNER];
const NAMES = { [VOLTA]: "Volta Audio", [NORTHBEAM]: "Northbeam Electronics", [CORNER]: "Corner Gadget" };
const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

// The POST requests of the browser context to the ledger.
function recordLedgerPosts(context) {
  const posts = [];
  context.on("request", (request) => {
    if (request.method() === "POST" && request.url() === `${API}/ledger/promises`) {
      posts.push(request.postDataJSON());
    }
  });
  return posts;
}

async function ledgerOf(request, shop) {
  const response = await request.get(`${API}/ledger/promises?shop=${encodeURIComponent(shop)}`);
  expect(response.status()).toBe(200);
  return response.json();
}

function row(page, origin) {
  return page.locator(`#results-rows tr[data-shop="${origin}"]`);
}

/**
 * Open the page with the stub model, send the form for Halo H3 to Kyiv and allow each shop.
 */
async function askHalo(page) {
  await installStubModel(page, { product: "Halo H3" });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Search" }).click();

  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "confirmed");
}

test('table column "In ledger" shows count from GET /ledger/promises for each shop', async ({ page, request }) => {
  const errors = watchConsole(page);
  const before = Object.fromEntries(await Promise.all(SHOP_ORIGINS.map(async (shop) => [shop, (await ledgerOf(request, shop)).count])));
  await askHalo(page);
  await expect(page.locator("#results-table thead th", { hasText: "In ledger" })).toHaveCount(1);
  for (const shop of SHOP_ORIGINS) {
    const cell = row(page, shop).locator('[data-cell="ledger"]');
    await expect(cell).toHaveAttribute("data-count", String(before[shop]));
    await expect(cell.locator(".ledger-count")).toHaveText(reputationLines({ status: "ok", ...(await ledgerOf(request, shop)) }).signed);
  }
  expect(errors).toEqual([]);
});

test("Record button opens a dialog that lists exactly the records to send, without city", async ({ page, context }) => {
  const posts = recordLedgerPosts(context);
  await askHalo(page);
  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  const dialog = page.locator("#ledger-dialog");
  await expect(dialog).toBeVisible();

  // One record for each confirmed row, and nothing for the unconfirmed row.
  const records = dialog.locator("#ledger-dialog-list li");
  await expect(records).toHaveCount(2);
  const shops = await records.evaluateAll((items) => items.map((item) => item.dataset.shop).sort());
  expect(shops).toEqual([VOLTA, NORTHBEAM].sort());

  for (const [shop, price] of [[VOLTA, "€149.00"], [NORTHBEAM, "€145.00"]]) {
    const record = records.filter({ has: page.locator(`[data-field="shop"]`, { hasText: NAMES[shop] }) });
    await expect(record).toHaveCount(1);
    await expect(record.locator('[data-field="item"]')).toHaveText("Halo H3");
    await expect(record.locator('[data-field="price"]')).toHaveText(price);
    const delivery = await row(page, shop).locator('[data-cell="delivery"]').getAttribute("data-date");
    await expect(record.locator('[data-field="delivery_date"]')).toHaveAttribute("data-value", delivery);
  }

  // The record shows no city of the buyer.
  const recordText = await records.allTextContents();
  for (const city of CITIES) expect(recordText.join(" ")).not.toContain(city);
  expect(posts).toEqual([]);
});

test("Cancel sends nothing", async ({ page, context, request }) => {
  const posts = recordLedgerPosts(context);
  await askHalo(page);
  const before = (await ledgerOf(request, VOLTA)).count;
  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await expect(page.locator("#ledger-dialog")).toBeVisible();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#ledger-dialog")).toBeHidden();

  // Wait a short time for any late request. A wait cannot prove that no request comes,
  // but a POST that the click started is sent at once.
  await page.waitForTimeout(500);
  expect(posts).toEqual([]);
  expect((await ledgerOf(request, VOLTA)).count).toBe(before);
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeEnabled();
});

test("the write limit of the ledger shows when to record again, and the button stays on", async ({ page }) => {
  let wait = "40";
  await askHalo(page);
  await page.route(`${API}/ledger/promises`, (route) =>
    route.fulfill({ status: 429, headers: { "retry-after": wait }, contentType: "application/json", body: '{"error":"too_many_requests"}' }));
  const record = async () => {
    await page.getByRole("button", { name: "Record promises in the ledger" }).click();
    await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  };
  await record();
  await expect(page.locator("#ledger-status")).toContainText("Volta Audio: too many requests came from your network. The ledger takes new ones after one minute");
  wait = "3600";
  await record();
  await expect(page.locator("#ledger-status")).toContainText("too many requests came from your network today. The ledger takes new ones after 00:00 UTC");
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeEnabled();
});

test("Confirm sends one POST per confirmed row and the count grows by 1", async ({ page, context, request }) => {
  const errors = watchConsole(page);
  const posts = recordLedgerPosts(context);
  await askHalo(page);
  const before = Object.fromEntries(await Promise.all(SHOP_ORIGINS.map(async (shop) => [shop, (await ledgerOf(request, shop)).count])));

  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.locator("#ledger-dialog")).toBeHidden();
  await expect(page.locator("#ledger-status")).toHaveText("2 promises recorded in the public ledger.");

  // One POST for each confirmed row. Each carries the envelope of the shop without a
  // change: the ledger server checks the signature itself.
  expect(posts).toHaveLength(2);
  for (const shop of [VOLTA, NORTHBEAM]) {
    const ref = await row(page, shop).getAttribute("data-ref");
    const fromShop = await (await request.get(`${shop}/api/offers/${ref}`)).json();
    const sent = posts.filter((body) => body.envelope?.statement?.shop === shop);
    expect(sent).toEqual([{ envelope: fromShop }]);
  }

  // The count of each confirmed shop grows by 1, in the ledger and in the table.
  for (const shop of [VOLTA, NORTHBEAM]) {
    const after = await ledgerOf(request, shop);
    expect(after.count).toBe(before[shop] + 1);
    await expect(row(page, shop).locator('[data-cell="ledger"]')).toHaveAttribute("data-count", String(before[shop] + 1));
    // The newest record is the record that the dialog showed.
    const newest = after.promises[0];
    expect(newest.item.title).toBe("Halo H3");
    expect(newest.price.amount_minor).toBe(Number(await row(page, shop).locator('[data-cell="price"]').getAttribute("data-amount-minor")));
    expect(newest.delivery_date).toBe(await row(page, shop).locator('[data-cell="delivery"]').getAttribute("data-date"));
    expect(JSON.stringify(newest)).not.toContain("Kyiv");
  }
  expect((await ledgerOf(request, CORNER)).count).toBe(before[CORNER]);
  await expect(row(page, CORNER).locator('[data-cell="ledger"]')).toHaveAttribute("data-count", String(before[CORNER]));

  // The same promises are not recorded twice from this page.
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeDisabled();
  expect(errors).toEqual([]);
});

test("the page says when a shop signed the same offer code before with other terms", async ({ page }) => {
  await askHalo(page);
  // No test shop signs one code twice, so the test gives the answer of the ledger for Volta.
  await page.route("**/ledger/promises", async (route) => {
    const sent = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (sent?.envelope?.statement?.shop !== VOLTA) return route.fallback();
    return route.fulfill({ status: 200, json: { id: 1, duplicate: true, other_terms: true } });
  });
  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.locator("#ledger-status")).toHaveText(
    "1 promise recorded in the public ledger. Volta Audio also signed this offer code with other terms. The ledger keeps the terms that it recorded first, not the terms of your offer.",
  );
  // The promise on this page is not in the ledger, and another click cannot change that.
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-recorded", "true");
  await expect(row(page, VOLTA)).not.toHaveAttribute("data-recorded", "true");
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeDisabled();
});

test("a chat message that asks no shop keeps the ledger counts of the table", async ({ page, request }) => {
  await askHalo(page);
  // The stub model answers this message with text and calls no shop. The table stays.
  await page.locator("#ns-input").fill("Thank you.");
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-send")).toHaveText("Send", { timeout: 60_000 });
  await expect(page.locator("#results-rows tr")).toHaveCount(3);

  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.locator("#ledger-status")).toHaveText("2 promises recorded in the public ledger.");
  for (const shop of SHOP_ORIGINS) {
    const { count } = await ledgerOf(request, shop);
    await expect(row(page, shop).locator('[data-cell="ledger"]')).toHaveAttribute("data-count", String(count));
  }
});

test("page shows the notice that ledger outcomes are demo data", async ({ page }) => {
  await askHalo(page);
  await page.locator("#ledger-why > summary").click();
  const notice = page.locator("#ledger-demo-note");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("demo data");
});

test("get_shop_promises is callable from another origin through the bridge", async ({ page, request }) => {
  const expected = await ledgerOf(request, VOLTA);
  // The Volta Audio page is another origin than the comparison site.
  await page.goto(`${VOLTA}/`);
  const outcome = await page.evaluate(async ({ compare, volta }) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${compare}/bridge/action-bridge.html`, "Firm Offer");
    await client.connect();
    try {
      const catalog = (await client.request("catalog")).map((entry) => entry.name);
      const value = await client.request("execute", { name: "get_shop_promises", args: { shop_origin: volta }, requestId: crypto.randomUUID() });
      return { catalog, value };
    } finally {
      client.dispose();
    }
  }, { compare: COMPARE, volta: VOLTA });
  expect(outcome.catalog).toContain("get_shop_promises");
  expect(outcome.value).toMatchObject({ shop: VOLTA, count: expected.count, kept: expected.kept, broken: expected.broken, demo: expected.demo });
  expect(JSON.stringify(outcome.value)).not.toContain("Kyiv");
});

test("the ledger cell shows signed and demo outcomes apart", async ({ page, request }) => {
  const errors = watchConsole(page);
  await askHalo(page);
  for (const shop of SHOP_ORIGINS) {
    const answer = await ledgerOf(request, shop);
    const text = row(page, shop).locator('[data-cell="ledger"] .ledger-count');
    await expect(text).toHaveText(reputationLines({ status: "ok", ...answer }).signed);
    await expect(text).not.toContainText("%");
  }
  expect(errors).toEqual([]);
});

test("the counts link to the promise record of the shop, and How outcomes are set opens with the keyboard", async ({ page, request }) => {
  await askHalo(page);
  const count = row(page, VOLTA).locator('[data-cell="ledger"] a.ledger-count');
  await expect(count).toHaveAttribute("href", `promises.html?shop=${encodeURIComponent(VOLTA)}`);

  const details = page.locator("#ledger-why");
  await expect(details).not.toHaveAttribute("open", "");
  const summary = details.locator("summary");
  await expect(summary).toHaveText("How outcomes are set");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(details).toContainText("signed answer to a reservation");
  await expect(details).toContainText("Demo data");

  // Recording the promises reads the counts again, and the text follows the ledger.
  const before = (await ledgerOf(request, VOLTA)).count;
  await page.getByRole("button", { name: "Record promises in the ledger" }).click();
  await page.locator("#ledger-dialog").getByRole("button", { name: "Record", exact: true }).click();
  await expect(row(page, VOLTA).locator('[data-cell="ledger"]')).toHaveAttribute("data-count", String(before + 1));
  await expect(count).toHaveText(reputationLines({ status: "ok", ...(await ledgerOf(request, VOLTA)) }).signed);
});
