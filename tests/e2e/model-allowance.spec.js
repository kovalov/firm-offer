// What the buyer sees when the model proxy of the site refuses a call: the daily allowance
// of the visitor is used up, the spend cap of the site is reached, or the Otari key of the
// site has no credit. The proxy answers 200 with the message as an assistant reply. The tests
// use the reply of the Worker code (allowanceStream). The runtime shows that message in the
// chat. The page also shows it under the form, so a buyer who uses the form sees it too.
// The last tests cover an HTTP refusal: 413 from the proxy, and 429 from the provider of a
// visitor who uses their own key.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { ALLOWANCE_MESSAGES } from "../../shared/model-allowance.js";
import { allowanceStream } from "../../worker/src/allowance-reply.js";
import { installStubModel } from "./stub-model.js";

const DAILY_LIMIT = ALLOWANCE_MESSAGES.dailyLimit;
const VOLTA_ROW = '#results-rows tr[data-shop="http://127.0.0.1:8791"]';

const allowanceReply = () => ({
  status: 200,
  headers: { "access-control-allow-origin": "*" },
  contentType: "text/event-stream; charset=utf-8",
  body: allowanceStream(DAILY_LIMIT),
});

/**
 * Make the proxy answer the model calls that match this rule with the daily limit message.
 * The other calls go to the scripted model.
 */
async function refuse(page, match) {
  let refused = 0;
  await page.route("**/v1/chat/completions", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataJSON();
    const tools = (body?.tools ?? []).map((tool) => tool.function?.name);
    if (!match(tools, body?.messages ?? [])) return route.fallback();
    refused += 1;
    await route.fulfill(allowanceReply());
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

test("the limit for the main agent shows the proxy message under the form and in the chat", async ({ page }) => {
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

test("the limit for a shop agent shows the proxy message under the form and confirms no row", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await refuse(page, (tools) => tools.includes("website_request_offer"));
  const pageErrors = await openPage(page);

  await sendForm(page);

  await expect(page.locator("#model-notice")).toBeVisible();
  await expect(page.locator("#model-notice")).toHaveText(DAILY_LIMIT);
  // No row is confirmed without a signed offer.
  await expect(page.locator(VOLTA_ROW)).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator(VOLTA_ROW)).toHaveAttribute("data-reason", "no_offer_ref");
  await expect(page.locator('#results-rows tr[data-state="confirmed"]')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("the limit after the shops answered confirms no row and is not the explanation of the table", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  // The main agent calls the shops. Its next call, after their replies, gets the limit.
  await refuse(page, (tools, messages) => tools.includes("website_check_offers") && messages.some((message) => message.role === "tool"));
  const pageErrors = await openPage(page);

  await sendForm(page);

  await expect(page.locator("#model-notice")).toHaveText(DAILY_LIMIT);
  await expect(page.locator("#ns-msgs")).toContainText(DAILY_LIMIT);
  await expect(page.locator(VOLTA_ROW)).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#results-explanation")).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("the limit of offer_explainer does not become the explanation when the main agent repeats it", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"], answer: `Sorry. ${DAILY_LIMIT}` });
  // offer_explainer is the only agent without tools.
  const refused = await refuse(page, (tools) => tools.length === 0);
  await openPage(page);

  await sendForm(page);

  expect(refused()).toBe(1);
  await expect(page.locator("#model-notice")).toHaveText(DAILY_LIMIT);
  await expect(page.locator(VOLTA_ROW)).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#results-explanation")).toBeHidden();
});

test("with the limit of offer_explainer, the chat still shows no price that the page did not check", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"], answer: "Volta Audio asks only €99." });
  await refuse(page, (tools) => tools.length === 0);
  await openPage(page);

  await sendForm(page);

  await expect(page.locator(VOLTA_ROW)).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator('#ns-msgs [data-guarded="replaced"]')).toHaveCount(1);
  await expect(page.locator("#ns-msgs")).not.toContainText("€99");
  await expect(page.locator("#results-explanation")).toBeHidden();
});

test("the notice goes away when the next request starts", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  let refuseCalls = true;
  await page.route("**/v1/chat/completions", async (route) => {
    if (!refuseCalls || route.request().method() !== "POST") return route.fallback();
    await route.fulfill(allowanceReply());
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

test("an HTTP 413 of the proxy still shows its message under the form", async ({ page }) => {
  const text = "This conversation is too long for the free model of this site. Click New chat and send your request again.";
  await installStubModel(page, { shops: ["volta_audio"] });
  await page.route("**/v1/chat/completions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ status: 413, headers: { "access-control-allow-origin": "*" }, contentType: "text/plain; charset=utf-8", body: text });
  });
  await openPage(page);
  await sendForm(page);
  await expect(page.locator("#model-notice")).toHaveText(text);
});

test("a 429 from the provider of the visitor's own key shows the runtime's message under the form", async ({ page }) => {
  await installStubModel(page, { shops: ["volta_audio"] });
  await page.route("**/v1/chat/completions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ status: 429, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: { message: "Slow down." } }) });
  });
  await openPage(page);
  const settings = page.locator("#agent-app details.ns-settings");
  if (!(await settings.evaluate((element) => element.open))) await settings.locator("summary").first().click();
  // A test value, not a secret. The runtime sends a key that it does not know to byok_router.
  await page.locator("#ns-key").fill("fo-e2e-test-byok-key-NOT-A-SECRET-7Q3M9X2K");
  await Promise.all([page.waitForEvent("load"), page.locator("#ns-apply").click()]);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");

  await sendForm(page);

  await expect(page.locator("#model-notice")).toContainText("api.otari.ai has reached its limit (HTTP 429)");
});
