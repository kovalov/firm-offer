// The page without a model. When the free allowance is used up, the proxy answers with the fixed
// script of worker/src/scripted-reply.js. The tests use the Worker code. The agent networks,
// the consent cards, the signed offers of the shops and the checks of the page are real.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.

import { test, expect } from "@playwright/test";
import { SCRIPT_NOTICE } from "../../shared/model-allowance.js";
import { scriptedReply } from "../../worker/src/scripted-reply.js";
import { openAssistant } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization" };

async function openPage(page, address = "/") {
  const unknown = [];
  await page.route("**/v1/chat/completions", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = route.request().postDataJSON();
    const reply = scriptedReply(body);
    // The test shops of the "test" environment are not agents of this project.
    if (reply === null && !JSON.stringify(body).includes("a test shop of Firm Offer")) unknown.push(body);
    await route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/event-stream; charset=utf-8" }, body: reply ?? "data: [DONE]\n\n" });
  });
  await page.goto(address);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  return unknown;
}

/** Click this button and answer each consent card with "Allow" until the turn ends. */
async function run(page, button) {
  const sent = page.locator("#ns-msgs .ns-msg.user");
  const before = await sent.count();
  await button.click();
  await expect(sent).toHaveCount(before + 1);
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await page.locator("#ns-send").textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    await open.first().getByRole("button", { name: "Allow", exact: true }).click();
  }
}

const row = (page, shop) => page.locator(`#results-rows tr[data-shop="${shop}"]`);
const demo = (page) => page.getByRole("button", { name: "Search" });

test("without a model, the shops still sign and the page checks, and the page says that no model answered", async ({ page }) => {
  const unknown = await openPage(page);
  await run(page, demo(page));

  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "out_of_stock");
  await expect(row(page, CORNER)).toHaveAttribute("data-state", "unconfirmed");
  await expect(page.locator("#results-explanation")).toHaveAttribute("data-replaced", "false");
  await expect(page.locator("#results-explanation")).toContainText("Volta Audio made a firm offer");
  for (const place of ["#results-explanation", "#model-notice", "#ns-msgs"]) await expect(page.locator(place)).toContainText(SCRIPT_NOTICE);
  await expect(page.locator(".ns-llmbadge")).toHaveText("No AI model answered");
  expect(unknown).toEqual([]);
  await page.screenshot({ path: "tests/e2e/screenshots/fixed-script-1280.png", fullPage: true });
});

test("without a model, the second round gives signed delivery options", async ({ page }) => {
  const unknown = await openPage(page, "/?product=Halo+H3&city=Warsaw");
  await run(page, page.getByRole("button", { name: "Search" }));
  await run(page, page.getByRole("button", { name: "Ask for delivery options" }));
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(row(page, VOLTA).locator(".option-choice")).toBeVisible();
  expect(unknown).toEqual([]);
});

test("without a model, the rogue shop is not confirmed", async ({ page }) => {
  const unknown = await openPage(page, "/?rogue=1");
  await run(page, demo(page));
  await expect(row(page, CORNER)).toHaveAttribute("data-reason", "key_unavailable");
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#rogue-sent")).toBeVisible();
  expect(unknown).toEqual([]);
});

test("without a model, a chat message without a request gets the help text of the script", async ({ page }) => {
  await openPage(page);
  await openAssistant(page);
  await page.locator("#ns-input").fill("Which shop is the best?");
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-msgs")).toContainText("The script reads only a product and a delivery city.");
  await expect(page.locator("#results")).toBeHidden();
});
