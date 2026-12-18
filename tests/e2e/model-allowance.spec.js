// What the buyer sees when the model proxy of the site refuses a call: the daily allowance
// of the visitor is used up, the spend cap of the site is reached, or the Otari key of the
// site has no credit. The proxy answers 429 with a text/plain message for the buyer.
// The runtime shows that message in the chat. The page also shows it under the form, so a
// buyer who uses the form sees it too.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const DAILY_LIMIT = "Today's free model allowance on this site is used up. To continue, add your own key in ⚙ AI model settings.";

/**
 * Make the proxy refuse the model calls that match this rule with 429 and the daily limit
 * message. The other calls go to the scripted model.
 */
async function refuse(page, match) {
  let refused = 0;
  await page.route("**/v1/chat/completions", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const tools = (request.postDataJSON()?.tools ?? []).map((tool) => tool.function?.name);
    if (!match(tools)) return route.fallback();
    refused += 1;
    await route.fulfill({
      status: 429,
      headers: { "access-control-allow-origin": "*" },
      contentType: "text/plain; charset=utf-8",
      body: DAILY_LIMIT,
    });
  });
  return () => refused;
}

/** Send the form and answer each consent card with "Allow" until the turn ends. */
async function sendForm(page) {
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  // A refused call can end the turn at once, so wait for the new message of the buyer,
  // not for the Send button to change.
  const sent = page.locator("#ns-msgs .ns-msg.user");
  const before = await sent.count();
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await expect(sent).toHaveCount(before + 1);
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }
}

async function openPage(page) {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  return pageErrors;
}

test("a 429 for the main agent shows the proxy message under the form and in the chat", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  const refused = await refuse(page, (tools) => tools.includes("website_check_offers"));
  const pageErrors = await openPage(page);
  await expect(page.locator("#model-notice")).toBeHidden();

  await sendForm(page);

  expect(refused()).toBeGreaterThan(0);
  await expect(page.locator("#model-notice")).toBeVisible();
  await expect(page.locator("#model-notice")).toHaveText(DAILY_LIMIT);
  await expect(page.locator("#ns-msgs")).toContainText(DAILY_LIMIT);
  // The form is ready for the next request.
  await expect(page.getByRole("button", { name: "Find firm offers" })).toBeEnabled();
  expect(pageErrors).toEqual([]);
});

test("a 429 for a shop agent shows the proxy message under the form", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await refuse(page, (tools) => tools.includes("website_request_offer"));
  const pageErrors = await openPage(page);

  await sendForm(page);

  await expect(page.locator("#model-notice")).toBeVisible();
  await expect(page.locator("#model-notice")).toHaveText(DAILY_LIMIT);
  // No row is confirmed without a signed offer.
  await expect(page.locator('#results-rows tr[data-shop="http://127.0.0.1:8791"]')).toHaveAttribute("data-state", "unconfirmed");
  expect(pageErrors).toEqual([]);
});

test("the notice goes away when the next request starts", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  let refuseCalls = true;
  await page.route("**/v1/chat/completions", async (route) => {
    if (!refuseCalls || route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ status: 429, headers: { "access-control-allow-origin": "*" }, contentType: "text/plain; charset=utf-8", body: DAILY_LIMIT });
  });
  await openPage(page);
  await sendForm(page);
  await expect(page.locator("#model-notice")).toBeVisible();

  refuseCalls = false;
  await sendForm(page);
  await expect(page.locator("#model-notice")).toBeHidden();
  await expect(page.locator('#results-rows tr[data-shop="http://127.0.0.1:8791"]')).toHaveAttribute("data-state", "confirmed");
});

test("the notice goes away when the buyer clicks New chat", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await refuse(page, () => true);
  await openPage(page);
  await sendForm(page);
  await expect(page.locator("#model-notice")).toBeVisible();

  await page.locator("#ns-newchat").click();
  await expect(page.locator("#model-notice")).toBeHidden();
});

test("a 502 for one call does not show the notice", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await page.route("**/v1/chat/completions", async (route) => {
    const request = route.request();
    const tools = (request.postDataJSON()?.tools ?? []).map((tool) => tool.function?.name);
    if (request.method() !== "POST" || !tools.includes("website_request_offer")) return route.fallback();
    await route.fulfill({ status: 502, headers: { "access-control-allow-origin": "*" }, contentType: "text/plain; charset=utf-8", body: "The model service did not answer. Try again in a minute, or add your own key in ⚙ AI model settings." });
  });
  await openPage(page);
  await sendForm(page);
  await expect(page.locator('#results-rows tr[data-shop="http://127.0.0.1:8791"]')).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#model-notice")).toBeHidden();
});
