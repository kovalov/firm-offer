// End-to-end tests of a maximum price or a date that the buyer writes in the product field or
// in the chat. The page stops such a text before the AI model gets it.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel, openAssistant } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";

const formNotice = (page) => page.locator("#limit-notice");
const chatNotice = (page) => page.locator("#chat-limit-notice");

// After the notice, a quick second try is not a decision of the buyer (limit-notice.js).
const afterReading = (page) => page.clock.fastForward(1_000);

async function open(page) {
  await page.clock.install();
  await installStubModel(page, { product: "Halo H3" });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
}

async function allowCards(page, cards) {
  const card = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (let shop = 0; shop < cards; shop += 1) await card.first().getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
}

const find = (page) => page.getByRole("button", { name: "Search" }).click();

test("a maximum price in the product field stops the request, and the private field applies it", async ({ page }) => {
  await open(page);
  await page.getByLabel("Product").fill("Halo H3 under 147 EUR");
  await find(page);
  await expect(formNotice(page)).toContainText('"Maximum price, EUR"');
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(0);
  await expect(page.locator("#ns-input")).toHaveValue("");
  expect(page.stubPrompts).toHaveLength(0);

  // three-shops.spec.js checks that no prompt and no shop request has the value of this field.
  await page.getByLabel("Product").fill("Halo H3");
  await expect(formNotice(page)).toBeHidden();
  await page.getByLabel("Maximum price, EUR").fill("147");
  await find(page);
  await allowCards(page, 3);
  await expect(page.locator(`#results-rows tr[data-shop="${VOLTA}"]`)).toHaveAttribute("data-filter", "over_max_price");
});

test("a date in the product field names the date field", async ({ page }) => {
  await open(page);
  await page.getByLabel("Product").fill("Halo H3 by Friday");
  await find(page);
  await expect(formNotice(page)).toContainText('"Needed by"');
  expect(page.stubPrompts).toHaveLength(0);
});

test("a second click with the same text sends it, and the delivery options button still works", async ({ page }) => {
  await open(page);
  await page.getByLabel("Product").fill("Halo H3 under 147 EUR");
  await find(page);
  await expect(formNotice(page)).toBeVisible();
  await afterReading(page);
  await find(page);
  const mine = page.locator("#ns-msgs .ns-msg.user");
  await expect(mine).toHaveText("Find firm offers for Halo H3 under 147 EUR delivered to Kyiv.");
  await expect(formNotice(page)).toBeHidden();
  await expect(chatNotice(page)).toBeHidden();
  await allowCards(page, 3);
  await page.locator("#options-button").click();
  await expect(mine).toHaveCount(2);
  await expect(chatNotice(page)).toBeHidden();
});

test("a changed text gets a new check", async ({ page }) => {
  await open(page);
  await page.locator("#ns-input").fill("Halo H3 under 147 EUR");
  await page.locator("#ns-send").click();
  await expect(chatNotice(page)).toBeVisible();
  await page.locator("#ns-input").fill("Halo H3 under 148 EUR");
  await expect(chatNotice(page)).toBeHidden();
  await page.locator("#ns-send").click();
  await expect(chatNotice(page)).toBeVisible();
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(0);
});

test("a double click and a held Enter key do not send a text with a limit", async ({ page }) => {
  await open(page);
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.getByLabel("Product").fill("Halo H3 under 147 EUR");
  await page.getByRole("button", { name: "Search" }).dblclick();
  await expect(formNotice(page)).toBeVisible();
  await page.locator("#ns-input").fill("Halo H3 under 147 EUR");
  await page.locator("#ns-send").dblclick();
  await expect(chatNotice(page)).toBeVisible();
  // The second and later "down" events of one key are repeats of a held key.
  // The delay before a repeat can be long, so it is longer than the wait of the page here.
  const held = [["#ns-input", "#ns-input"], ["#ns-input", "#ns-send"], ['[name="product"]', '[name="product"]'], ['[name="product"]', "#request-form [type=submit]"]];
  for (const [index, [field, focus]] of held.entries()) {
    // A new text for each control, so the first try is the first one for this text.
    await page.locator(field).fill(`Halo H3 under ${150 + index} EUR`);
    await page.locator(focus).focus();
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.down("Enter");
      await page.clock.runFor(1_000);
    }
    await page.keyboard.up("Enter");
  }
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(0);
  await expect(page.locator("#ns-input")).toHaveValue("Halo H3 under 151 EUR");
});

test("guidance for a running request gets the same check", async ({ page }) => {
  await open(page);
  await page.getByLabel("Product").fill("Halo H3");
  await find(page);
  // The request waits for the consent of the buyer.
  await expect(page.locator("#ns-send")).toHaveText("Update");
  await page.locator("#ns-input").fill("max 147");
  await page.locator("#ns-send").click();
  await expect(chatNotice(page)).toBeVisible();
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(1);
  await afterReading(page);
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(2);
  await expect(chatNotice(page)).toBeHidden();
});

test("a chat message with no limit goes out at the first try", async ({ page }) => {
  await open(page);
  await page.locator("#ns-input").fill("Find firm offers for Halo H3 delivered to Kyiv.");
  await page.locator("#ns-input").press("Enter");
  await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(1);
  await expect(chatNotice(page)).toBeHidden();
});

for (const [name, send] of [
  ["the Send button", (page) => page.locator("#ns-send").click()],
  ["the Enter key", (page) => page.locator("#ns-input").press("Enter")],
]) {
  test(`a maximum price in the chat stops ${name}, and the second try sends the message`, async ({ page }) => {
    const text = "Find Halo H3 to Kyiv, my maximum is 147 EUR";
    await open(page);
    await page.locator("#ns-input").fill(text);
    await send(page);
    await expect(chatNotice(page)).toContainText('"Maximum price, EUR"');
    await expect(page.locator("#ns-input")).toHaveValue(text);
    await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveCount(0);
    expect(page.stubPrompts).toHaveLength(0);
    await afterReading(page);
    await send(page);
    await expect(page.locator("#ns-msgs .ns-msg.user")).toHaveText(text);
    await expect(chatNotice(page)).toBeHidden();
  });
}

test("the notices fit a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  await page.getByLabel("Product").fill("Halo H3 under 147 EUR by Friday");
  await find(page);
  await expect(formNotice(page)).toBeInViewport();
  await openAssistant(page);
  await page.locator("#ns-input").fill("Halo H3 under 147 EUR");
  await page.locator("#ns-send").click();
  await expect(chatNotice(page)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
