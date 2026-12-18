// End-to-end tests of the "Signature verified" disclosure on a confirmed row, with the
// scripted model (stub-model.js).
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// Demo data: Halo H3 is in stock at Volta (EUR 149) and at Northbeam (EUR 145). Corner
// Gadget signs no offers. So a Halo H3 request gives two confirmed rows and one
// unconfirmed row. The expiry test holds one unit of Halo H3 at Volta for 15 minutes.

import { test, expect } from "@playwright/test";
import { jwkThumbprint, keyForKid } from "../../shared/jwk-thumbprint.js";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const NORTHBEAM = "http://127.0.0.1:8792";
const CORNER = "http://127.0.0.1:8793";
const KEY_FILE = "/.well-known/firm-offer-key.json";

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

function row(page, origin) {
  return page.locator(`#results-rows tr[data-shop="${origin}"]`);
}

function badge(page, origin) {
  return row(page, origin).locator("details.trust-badge");
}

/**
 * Open the page with the stub model, send the form for Halo H3 to Kyiv and allow each shop.
 * beforeGoto runs before the page opens, for example to install the page clock.
 */
async function askHalo(page, { beforeGoto } = {}) {
  await installStubModel(page, { product: "Halo H3" });
  await beforeGoto?.();
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Halo H3");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();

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
  await expect(send).toHaveText("Send");
}

// Move the keyboard focus to this element with Tab presses only.
async function tabTo(page, locator) {
  const handle = await locator.elementHandle();
  for (let presses = 0; presses < 200; presses += 1) {
    await page.keyboard.press("Tab");
    if (await handle.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Tab did not reach the element.");
}

test("a confirmed row has a Signature verified disclosure that opens with the keyboard", async ({ page, request }) => {
  const errors = watchConsole(page);
  await askHalo(page);
  const details = badge(page, VOLTA);
  await expect(details).toHaveCount(1);
  await expect(details).not.toHaveAttribute("open", "");
  const summary = details.locator("summary");
  await expect(summary).toHaveText("Signature verified");

  await tabTo(page, summary);
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");

  const field = (name) => details.locator(`[data-field="${name}"]`);
  await expect(field("item")).toHaveText("Halo H3");
  await expect(field("price")).toHaveText("€149.00");
  await expect(field("city")).toHaveText("Kyiv");
  await expect(field("expires_at")).toHaveText(/^Valid until \d{2}:\d{2}$/);
  const ref = await row(page, VOLTA).getAttribute("data-ref");
  expect(await details.getAttribute("data-ref")).toBe(ref);

  // The key: the kid of the signed envelope and the thumbprint of that key in the shop's key file.
  const keys = await (await request.get(`${VOLTA}${KEY_FILE}`)).json();
  const envelope = await (await request.get(`${VOLTA}/api/offers/${ref}`)).json();
  const kid = envelope.kid;
  await expect(field("kid")).toHaveText(kid);
  const jwk = keyForKid(keys, kid);
  expect(jwk).not.toBeNull();
  await expect(field("thumbprint")).toHaveText(await jwkThumbprint(jwk));
  await expect(field("key_url").locator("a")).toHaveAttribute("href", `${VOLTA}${KEY_FILE}`);
  await expect(field("verified_at")).toHaveText(/^\d{2}:\d{2}$/);

  // The link to the check page carries the offer link of this row.
  const verify = new URL(await field("verify").locator("a").getAttribute("href"), page.url());
  expect(verify.pathname).toBe("/verify.html");
  expect(verify.searchParams.get("offer")).toBe(`${VOLTA}/api/offers/${ref}`);

  // Enter again closes it.
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open", "");
  expect(errors).toEqual([]);
});

test("an unconfirmed row has no badge", async ({ page }) => {
  await askHalo(page);
  await expect(row(page, CORNER)).toHaveAttribute("data-state", "unconfirmed");
  await expect(badge(page, CORNER)).toHaveCount(0);
  await expect(badge(page, NORTHBEAM)).toHaveCount(1);
});

test("an open badge stays open after another row expires, and a reserved row says its offer expired", async ({ page }) => {
  await askHalo(page, { beforeGoto: () => page.clock.install({ time: new Date() }) });
  const volta = row(page, VOLTA);

  // Reserve the Volta offer: a reserved row stays confirmed after its offer expires.
  const popupEvent = page.waitForEvent("popup");
  await volta.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await closed;
  await expect(volta).toHaveAttribute("data-reserved", /^RSV-[A-Z0-9]{8}$/);

  await badge(page, VOLTA).locator("summary").click();
  await expect(badge(page, VOLTA)).toHaveAttribute("open", "");

  await page.clock.fastForward(31 * 60_000);

  // Northbeam expired, so the page drew the table again.
  await expect(row(page, NORTHBEAM)).toHaveAttribute("data-state", "unconfirmed");
  await expect(badge(page, NORTHBEAM)).toHaveCount(0);
  await expect(volta).toHaveAttribute("data-state", "confirmed");
  await expect(badge(page, VOLTA)).toHaveAttribute("open", "");
  await expect(badge(page, VOLTA)).toHaveAttribute("data-expired", "true");
  await expect(badge(page, VOLTA).locator('[data-field="expires_at"]')).toHaveText(/^Expired at \d{2}:\d{2}$/);
});

test("the open badge does not widen the page at 375 px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await askHalo(page);
  await badge(page, VOLTA).locator("summary").click();
  await expect(badge(page, VOLTA)).toHaveAttribute("open", "");
  await expect(badge(page, VOLTA).locator('[data-field="thumbprint"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

// At 768 px the seven columns of the wide table are wider than the card on main already
// (main 888038b: scrollWidth 862 at 768), so the check there is that the open badge
// adds no width. At 1024 px the page has no horizontal scroll, closed or open.
for (const width of [768, 1024]) {
  test(`the open badge does not widen the page at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await askHalo(page);
    const scrollWidth = () => page.evaluate(() => document.documentElement.scrollWidth);
    const closed = await scrollWidth();
    if (width >= 1024) expect(closed, "closed").toBeLessThanOrEqual(width);
    await badge(page, VOLTA).locator("summary").click();
    await expect(badge(page, VOLTA)).toHaveAttribute("open", "");
    expect(await scrollWidth(), "open").toBeLessThanOrEqual(Math.max(closed, width));
  });
}
