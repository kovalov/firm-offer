// The comparison page around one request, at 375 and 1280 pixels wide.
// - Before the first request, a closed legend explains the three states of a row.
// - A request opens the window of the assistant with its consent cards, and the page shows a
//   card for each shop that says what happens there.
// - After the answer, the window closes, the page scrolls to the results, and each answered
//   consent card in the window becomes one line.
// - Each row is a card at each width: the shop, the state, the date and the price. A card has no
//   empty "—" line.
// - Counts use the correct word form ("1 shop", "3 shops"), and the countdown uses the
//   text font with numbers of one width, not a code font.
// Each test saves viewport screenshots in tests/e2e/screenshots/ (not in git) before it
// checks the layout.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel, openAssistant } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const WIDTHS = [375, 1280];
const SHOTS = "tests/e2e/screenshots";

test.use({ deviceScaleFactor: 2 });

const openCards = (page) => page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });

async function top(locator) {
  return (await locator.boundingBox()).y;
}

/**
 * Send the form and allow each shop. Before the first "Allow", call duringRun(page) with
 * the first consent card open.
 */
async function askFromForm(page, { product = "Sonar SX-200", duringRun } = {}) {
  await page.getByLabel("Product").fill(product);
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Search" }).click();
  const send = page.locator("#ns-send");
  await expect(send).not.toHaveText("Send");
  for (;;) {
    await expect.poll(async () => (await openCards(page).count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await openCards(page).count()) === 0) break;
    if (duringRun) {
      await duringRun(page);
      duringRun = null;
    }
    await openCards(page).first().getByRole("button", { name: "Allow", exact: true }).click();
  }
  await expect(send).toHaveText("Send");
}

/** While a consent card is open: the window of the assistant and the cards of the shops are there. */
async function expectWorkingLayout(page) {
  await expect.soft(page.locator("#ns-input")).toBeVisible();
  await expect.soft(openCards(page).first().getByRole("button", { name: "Allow", exact: true })).toBeInViewport({ ratio: 1 });
  await expect.soft(page.locator("#asking-shops li")).toHaveCount(3);
  await expect.soft(page.locator('#asking-shops li[data-asking="card"]')).toContainText("Waiting for you");
  await expect.soft(page.locator("#results")).toBeHidden();
}

for (const width of WIDTHS) {
  test(`comparison page at ${width} px: a legend of the three states before the first request`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installStubModel(page, { product: "Sonar SX-200" });
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
    await page.screenshot({ path: `${SHOTS}/results-layout-start-${width}.png` });

    await page.getByText("What each answer means").click();
    const legend = page.locator("#state-legend");
    await expect(legend).toBeVisible();
    const items = legend.locator("[data-legend-state]");
    await expect(items).toHaveCount(3);
    for (const [state, word] of [["confirmed", "Confirmed"], ["out_of_stock", "Out of stock"], ["unconfirmed", "Not confirmed"]]) {
      const item = legend.locator(`[data-legend-state="${state}"]`);
      await expect(item.locator(".state-word")).toHaveText(word);
      // The legend uses the same mark as the table.
      const mark = await item.locator(".state-word").evaluate((el) => getComputedStyle(el, "::before").content);
      expect(mark, `the ${state} legend item has a mark`).not.toBe("none");
    }
  });

  test(`comparison page at ${width} px: the window opens for the consent cards, and closes when the results are there`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installStubModel(page, { product: "Sonar SX-200", assistantOpen: false });
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");

    let openHeight = 0;
    await askFromForm(page, {
      duringRun: async () => {
        await expectWorkingLayout(page);
        openHeight = (await openCards(page).first().boundingBox()).height;
      },
    });
    await expect(page.locator("#results-rows tr")).toHaveCount(3);
    await expect(page.locator("#results-status")).toHaveText("3 shops checked.");
    // The page scrolls until the results start 16 px under the top of the screen.
    await expect.poll(() => page.evaluate(() => Math.round(document.querySelector("#results").getBoundingClientRect().top)), { timeout: 5_000 }).toBe(16);
    await page.screenshot({ path: `${SHOTS}/results-layout-answered-${width}.png` });

    await expect(page.locator("#assistant")).toBeHidden();
    await expect(page.locator("#asking")).toBeHidden();
    await openAssistant(page);
    // Each answered consent card stays, as one line with its decision.
    const cards = page.locator("#agent-app .ns-consent:not(.ns-action-window)");
    await expect(cards).toHaveCount(3);
    for (const card of await cards.all()) {
      await expect(card.locator(".ns-consent-done")).toBeVisible();
      await expect(card.locator(".ns-consent-sub")).toBeHidden();
      await expect(card.locator(".ns-consent-req")).toBeHidden();
      expect((await card.boundingBox()).height, "an answered consent card is at most 60% of an open card").toBeLessThanOrEqual(openHeight * 0.6);
    }
    await page.locator("#assistant").screenshot({ path: `${SHOTS}/results-layout-chat-folded-${width}.png` });

    // A message in the chat that asks no shop keeps the table, and the table stays first.
    await page.locator("#ns-input").fill("Thanks");
    await page.locator("#ns-send").click();
    await expect(page.locator("#ns-msgs .ns-msg.bot").last()).toHaveText("You are welcome.");
    await expect(page.locator("#ns-send")).toHaveText("Send");
    await expect(page.locator("#results-rows tr")).toHaveCount(3);

    // A new request: the cards of the shops take the place of the old results. The consent
    // cards of the first request stay folded.
    if (width <= 720) await page.locator("#assistant-close").click();
    await page.locator("#request-form").scrollIntoViewIfNeeded();
    await askFromForm(page, {
      product: "Halo H3",
      duringRun: async () => {
        await expectWorkingLayout(page);
        for (const card of (await cards.all()).slice(0, 3)) await expect.soft(card.locator(".ns-consent-sub")).toBeHidden();
      },
    });
    await expect(page.locator("#results-heading")).toContainText("Halo H3");
    // The visitor opened the window, so it stays open. The sheet of a phone covers the results, so
    // it closes.
    if (width <= 720) await expect(page.locator("#assistant")).toBeHidden();
    else await expect(page.locator("#assistant")).toBeVisible();
  });
}

for (const width of WIDTHS) {
  test(`comparison page at ${width} px: each row is a card with the best match first`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installStubModel(page, { product: "Sonar SX-200", assistantOpen: false });
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
    await askFromForm(page);
    await expect(page.locator("#results-rows tr")).toHaveCount(3);
    await page.locator("#results").screenshot({ path: `${SHOTS}/results-layout-cards-${width}.png` });
    await expect(page.locator("#results-answer")).toHaveText("1 of 3 shops signed an offer");

    const volta = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
    await expect(page.locator("#results-rows tr").first()).toHaveAttribute("data-shop", VOLTA);
    await expect(page.locator("#results-rows tr[data-best]")).toHaveCount(1);
    await expect(volta).toHaveAttribute("data-best", "true");
    // In the card, one fact is under the other.
    let last = await top(volta.locator("th"));
    for (const name of ["state", "delivery", "price", "reserve"]) {
      const next = await top(volta.locator(`[data-cell="${name}"]`));
      expect(next, `the place of ${name}`).toBeGreaterThan(last);
      last = next;
    }
    // On a wide screen the cards are side by side, on a phone one under the other.
    const [first, second] = await page.locator("#results-rows tr").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().x));
    if (width > 720) expect(second).toBeGreaterThan(first);
    else expect(second).toBe(first);

    // The rows without an offer keep "—" in the text of the cell, but the card shows no empty line.
    for (const origin of [NORTHBEAM, CORNER]) {
      const row = page.locator(`#results-rows tr[data-shop="${origin}"]`);
      await expect(row.locator('[data-cell="price"]')).toHaveText("—");
      await expect(row.locator('[data-cell="price"]')).toBeHidden();
      await expect(row.locator('[data-cell="delivery"]')).toBeHidden();
    }
    // Screen readers still get a table.
    await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
    await expect(page.getByRole("rowheader", { name: "Volta Audio" })).toBeVisible();
  });
}

test("the countdown uses the text font with numbers of one width", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installStubModel(page, { product: "Sonar SX-200" });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await askFromForm(page);
  const expiry = page.locator(`#results-rows tr[data-shop="${VOLTA}"] .expiry`);
  await expect(expiry).toHaveText(/^Valid for /);
  const [expiryStyle, bodyFont] = await Promise.all([
    expiry.evaluate((el) => ({ font: getComputedStyle(el).fontFamily, numeric: getComputedStyle(el).fontVariantNumeric })),
    page.evaluate(() => getComputedStyle(document.body).fontFamily),
  ]);
  expect(expiryStyle.font, "the countdown uses the font of the page").toBe(bodyFont);
  expect(expiryStyle.numeric).toContain("tabular-nums");
});

test("counts use the correct word form", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installStubModel(page, { product: "Sonar SX-200", shops: ["volta_audio"] });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await askFromForm(page);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await expect(page.locator("#results-status")).toHaveText("1 shop checked. 2 shops not asked.");
  const ledger = page.locator(`#results-rows tr[data-shop="${VOLTA}"] [data-cell="ledger"]`);
  await expect(ledger).toHaveAttribute("data-count", /^\d+$/);
  const count = Number(await ledger.getAttribute("data-count"));
  await expect(ledger).toHaveText(new RegExp(`^${count} ${count === 1 ? "promise" : "promises"}(:|$)`));
  await expect(page.locator("#results")).not.toContainText("(s)");
});
