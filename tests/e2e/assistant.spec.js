// The window of the assistant (assistant-window.js): what opens it and what closes it.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const panel = (page) => page.locator("#assistant");
const askButton = (page) => page.locator("#assistant-open");
const openCards = (page) => page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });

async function open(page) {
  await installStubModel(page, { product: "Sonar SX-200", assistantOpen: false });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
}

test("the window is closed at the start, Ask opens it, and Escape closes it", async ({ page }) => {
  await open(page);
  await expect(panel(page)).toBeHidden();
  await expect(askButton(page)).toHaveAttribute("aria-expanded", "false");
  await askButton(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator("#ns-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(askButton(page)).toBeFocused();
});

test("a window that the visitor opened is open after a reload", async ({ page }) => {
  await open(page);
  await askButton(page).click();
  await page.reload();
  await expect(panel(page)).toBeVisible();
  await page.locator("#assistant-close").click();
  await page.reload();
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await expect(panel(page)).toBeHidden();
});

test("a closed window says that a card waits, and the next card opens it again", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(openCards(page)).toHaveCount(1);
  await page.locator("#assistant-close").click();
  await expect(askButton(page)).toHaveText("Answer the assistant");
  await askButton(page).click();
  await openCards(page).first().getByRole("button", { name: "Decline", exact: true }).click();
  await expect(page.locator('#asking-shops li[data-asking="declined"]')).toHaveCount(1);
  await expect(openCards(page)).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
});

test("no row of the window covers another one, on a phone and on a desktop", async ({ page }) => {
  await open(page);
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    if (await askButton(page).isVisible()) await askButton(page).click();
    const send = await page.locator("#ns-send").boundingBox();
    const agents = await page.locator("#agents-panel").boundingBox();
    expect(send.y + send.height, `the field ends above the list of agents at ${width} px`).toBeLessThanOrEqual(agents.y);
  }
});

test("the Ask button covers no part of the link to the promise record", async ({ page }) => {
  for (const [width, height] of [[1440, 900], [1280, 800], [834, 1112]]) {
    await page.setViewportSize({ width, height });
    await open(page);
    const link = page.getByRole("link", { name: "Open the record" });
    await link.scrollIntoViewIfNeeded();
    const ask = await askButton(page).boundingBox();
    const box = await link.boundingBox();
    expect(box.x + box.width, `at ${width} px`).toBeLessThan(ask.x);
  }
});
