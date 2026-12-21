// The comparison page after the answer, at 375 and 1280 pixels wide.
// - Before the first request, a short legend explains the three states of a row.
// - While the assistant works, the chat with its consent cards stays first, so the layout
//   does not move under an open consent card.
// - After the answer, the results come before the form and the chat, the page scrolls to
//   them, the list of agents folds and each answered consent card becomes one line. The
//   chat input stays visible: the conformance check (P1) needs it.
// - On a phone each row is a compact card: the state, the price and the delivery date on
//   one line, and no empty "—" line.
// - Counts use the correct word form ("1 shop", "3 shops"), and the countdown uses the
//   text font with numbers of one width, not a code font.
// Each test saves viewport screenshots in tests/e2e/screenshots/ (not in git) before it
// checks the layout.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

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
  await page.getByRole("button", { name: "Find firm offers" }).click();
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

/** While a consent card is open: the chat comes first and the list of agents is open. */
async function expectWorkingLayout(page) {
  await expect.soft(page.locator("#ns-input")).toBeVisible();
  await expect.soft(page.locator("#agents-panel")).toHaveAttribute("open", "");
  const results = page.locator("#results");
  if (await results.isVisible()) {
    expect.soft(await top(page.locator("#assistant")), "the chat stays above the results while a consent card is open").toBeLessThan(await top(results));
  }
}

for (const width of WIDTHS) {
  test(`comparison page at ${width} px: a legend of the three states before the first request`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installStubModel(page, { product: "Sonar SX-200" });
    await page.goto("/");
    await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
    await page.screenshot({ path: `${SHOTS}/results-layout-start-${width}.png` });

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

  test(`comparison page at ${width} px: after the answer the results come first, and the agents and the consent cards fold`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installStubModel(page, { product: "Sonar SX-200" });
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

    expect(await top(page.locator("#results")), "the results are above the chat").toBeLessThan(await top(page.locator("#assistant")));
    expect(await top(page.locator("#results")), "the results are above the form").toBeLessThan(await top(page.locator("#request-form")));
    await expect(page.locator("#agents-panel")).not.toHaveAttribute("open", "");
    await expect(page.locator("#ns-input")).toBeVisible();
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
    await expect.poll(async () => (await top(page.locator("#results"))) < (await top(page.locator("#assistant"))), { timeout: 5_000 }).toBe(true);
    await expect(page.locator("#agents-panel")).not.toHaveAttribute("open", "");

    // A new request: the chat comes first again while the assistant works. The consent cards
    // of the first request stay folded.
    await page.locator("#request-form").scrollIntoViewIfNeeded();
    await askFromForm(page, {
      product: "Halo H3",
      duringRun: async () => {
        await expectWorkingLayout(page);
        for (const card of (await cards.all()).slice(0, 3)) await expect.soft(card.locator(".ns-consent-sub")).toBeHidden();
      },
    });
    await expect(page.locator("#results-heading")).toContainText("Halo H3");
    expect(await top(page.locator("#results"))).toBeLessThan(await top(page.locator("#assistant")));
  });
}

test("comparison page at 375 px: each row is a compact card with the state, the price and the date on one line", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await installStubModel(page, { product: "Sonar SX-200" });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await askFromForm(page);
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
  await page.locator("#results").screenshot({ path: `${SHOTS}/results-layout-cards-375.png` });

  const middle = async (locator) => {
    const box = await locator.boundingBox();
    return box.y + box.height / 2;
  };
  const volta = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  const stateMiddle = await middle(volta.locator('[data-cell="state"] .state-word'));
  for (const name of ["price", "delivery"]) {
    const cell = volta.locator(`[data-cell="${name}"]`);
    await expect(cell).toBeVisible();
    expect(Math.abs((await middle(cell)) - stateMiddle), `the ${name} is on the line of the state`).toBeLessThanOrEqual(2);
  }
  // The rows without an offer keep "—" in the cell text for the wide table, but the card
  // does not show an empty line.
  for (const origin of [NORTHBEAM, CORNER]) {
    const row = page.locator(`#results-rows tr[data-shop="${origin}"]`);
    await expect(row.locator('[data-cell="price"]')).toHaveText("—");
    await expect(row.locator('[data-cell="price"]')).toBeHidden();
    await expect(row.locator('[data-cell="delivery"]')).toBeHidden();
  }
  const dashes = await page.locator("#results-rows").evaluate((body) =>
    [...body.querySelectorAll("td, th")].filter((el) => el.textContent.trim() === "—" && el.getClientRects().length > 0).length);
  expect(dashes, "no visible cell holds only a dash").toBe(0);
  // The card is shorter than the card with one line for each cell: the state, the price and
  // the date take one line, not three.
  const priceLeft = (await volta.locator('[data-cell="price"]').boundingBox()).x;
  const stateLeft = (await volta.locator('[data-cell="state"]').boundingBox()).x;
  expect(priceLeft, "the price is next to the state, not under it").toBeGreaterThan(stateLeft);
});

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
