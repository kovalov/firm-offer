// Layout checks (Task 19): the comparison page and the three shop pages at 375 and 1280
// pixels wide. Each test saves a full-page screenshot in tests/e2e/screenshots/ (not in
// git), checks that the page has no horizontal scroll, and checks that the console has
// no errors.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const SHOPS = [
  { key: "volta", origin: VOLTA, name: "Volta Audio" },
  { key: "northbeam", origin: NORTHBEAM, name: "Northbeam Electronics" },
  { key: "corner", origin: CORNER, name: "Corner Gadget" },
];
const WIDTHS = [375, 1280];
const SHOTS = "tests/e2e/screenshots";

// The page scrolls to the results at the end of a message. Without motion the scroll is
// instant, so the boxes do not move between two measurements.
test.use({ deviceScaleFactor: 2, reducedMotion: "reduce" });

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

async function expectNoHorizontalScroll(page) {
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
  expect(widths.page, "page width is not more than the viewport width").toBeLessThanOrEqual(widths.view);
}

/**
 * Send the form for Sonar SX-200 to Kyiv and allow each shop. Volta gives a confirmed
 * row, Northbeam an out_of_stock row, Corner an unconfirmed row. product and deadline
 * change the request. cardShot: the path of a
 * screenshot of the first consent card, as the visitor sees it.
 */
async function askSonar(page, { cardShot, product = "Sonar SX-200", deadline } = {}) {
  await installStubModel(page, { product });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  if (deadline) await page.getByLabel("Needed by", { exact: true }).fill(deadline);
  await page.getByRole("button", { name: "Find firm offers" }).click();
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    if (cardShot) {
      await open.first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: cardShot });
      cardShot = null;
    }
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(send).toHaveText("Send");
}

for (const width of WIDTHS) {
  test(`comparison page at ${width} px: empty state, then the table with three states that differ in text`, async ({ page }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width, height: 900 });

    await installStubModel(page, { product: "Sonar SX-200" });
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/compare-start-${width}.png`, fullPage: true });

    await askSonar(page, { cardShot: `${SHOTS}/compare-consent-${width}.png` });
    // Each state has its own words, so the table does not depend on color.
    const stateOf = (origin) => page.locator(`#results-rows tr[data-shop="${origin}"] [data-cell="state"]`);
    await expect(stateOf(VOLTA)).toHaveText("Confirmed");
    await expect(stateOf(NORTHBEAM)).toHaveText("Out of stock");
    await expect(stateOf(CORNER)).toHaveText("Not confirmed");
    // The confirmed row counts down to the end of its offer.
    const expiry = page.locator(`#results-rows tr[data-shop="${VOLTA}"] [data-cell="note"] .expiry`);
    await expect(expiry).toHaveText(/^Valid for (\d+ min )?\d+ s, until \d{2}:\d{2}\.$/);
    const first = await expiry.textContent();
    await expect(expiry).not.toHaveText(first, { timeout: 3_000 });
    await expect(page.locator("#ledger-demo-note")).toBeVisible();

    await expectNoHorizontalScroll(page);
    // The table must fit in its card: a cut column does not make the page scroll.
    const fit = await page.evaluate(() => {
      const card = document.querySelector("#results").getBoundingClientRect();
      const table = document.querySelector("#results-table").getBoundingClientRect();
      const reserve = document.querySelector('#results-rows tr[data-state="confirmed"] [data-action="reserve"]').getBoundingClientRect();
      return { card: card.right, table: table.right, reserve: reserve.right };
    });
    expect(fit.table, "the table ends inside its card").toBeLessThanOrEqual(fit.card);
    expect(fit.reserve, "the Reserve button ends inside the card").toBeLessThanOrEqual(fit.card);
    await page.screenshot({ path: `${SHOTS}/compare-results-${width}.png`, fullPage: true });
    await page.locator("#results").screenshot({ path: `${SHOTS}/compare-table-${width}.png` });

    await page.getByRole("button", { name: "Record promises in the ledger" }).click();
    await expect(page.locator("#ledger-dialog")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/compare-ledger-dialog-${width}.png` });
    await page.locator("#ledger-cancel").click();

    // The shop's reservation window. Cancel reserves nothing, so the stock stays.
    const popupEvent = page.waitForEvent("popup");
    await page.locator(`#results-rows tr[data-shop="${VOLTA}"]`).getByRole("button", { name: "Reserve" }).click();
    const popup = await popupEvent;
    const popupErrors = watchConsole(popup);
    await popup.setViewportSize({ width, height: 900 });
    await expect(popup.getByRole("button", { name: "Confirm reservation" })).toBeVisible();
    await expectNoHorizontalScroll(popup);
    await popup.screenshot({ path: `${SHOTS}/shop-volta-reserve-window-${width}.png`, fullPage: true });
    await popup.getByRole("button", { name: "Cancel" }).click();
    expect(popupErrors).toEqual([]);

    // After Cancel the Reserve cell holds the button and a note. Both stay in one column.
    const reserveCell = page.locator(`#results-rows tr[data-shop="${VOLTA}"] [data-cell="reserve"]`);
    await expect(reserveCell.locator(".reserve-note")).toHaveText("You cancelled. Nothing was reserved.");
    const [buttonBox, noteBox] = await Promise.all([reserveCell.locator("button").boundingBox(), reserveCell.locator(".reserve-note").boundingBox()]);
    expect(Math.abs(noteBox.x - buttonBox.x), "the note starts under the button").toBeLessThanOrEqual(1);
    await expectNoHorizontalScroll(page);
    await page.locator("#results").screenshot({ path: `${SHOTS}/compare-table-cancelled-${width}.png` });

    expect(errors).toEqual([]);
  });

  test(`comparison page at ${width} px: a note with a filter reason and a countdown stays in one column`, async ({ page }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width, height: 900 });
    // Halo H3 needed in 2 days: Northbeam (3 days) is after the deadline. Its note has the
    // filter reason and the countdown.
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 2);
    await askSonar(page, { product: "Halo H3", deadline: date.toISOString().slice(0, 10) });
    const note = page.locator(`#results-rows tr[data-shop="${NORTHBEAM}"] [data-cell="note"]`);
    await expect(note).toContainText("after the date you need");
    const expiry = note.locator(".expiry");
    await expect(expiry).toHaveText(/^Valid for /);
    // The note cell has no column name on a phone (a compact card, results-layout.spec.js):
    // the countdown starts on the text edge of the note (inside its padding) and ends inside it.
    const [noteBox, expiryBox, paddingLeft] = await Promise.all([
      note.boundingBox(),
      expiry.boundingBox(),
      note.evaluate((td) => parseFloat(getComputedStyle(td).paddingLeft) || 0),
    ]);
    expect(Math.abs(expiryBox.x - (noteBox.x + paddingLeft)), "the countdown starts on the text edge of the note").toBeLessThanOrEqual(1);
    expect(expiryBox.x + expiryBox.width).toBeLessThanOrEqual(noteBox.x + noteBox.width + 1);
    await expectNoHorizontalScroll(page);
    await page.locator("#results").screenshot({ path: `${SHOTS}/compare-table-filter-${width}.png` });
    expect(errors).toEqual([]);
  });

  for (const shop of SHOPS) {
    test(`${shop.name} storefront at ${width} px`, async ({ page }) => {
      const errors = watchConsole(page);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${shop.origin}/`);
      await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
      await expect(page.locator("#catalog-status")).toHaveText(/^\d+ models\.$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(shop.name);
      await expectNoHorizontalScroll(page);
      await page.screenshot({ path: `${SHOTS}/shop-${shop.key}-${width}.png`, fullPage: true });
      expect(errors).toEqual([]);
    });
  }
}
