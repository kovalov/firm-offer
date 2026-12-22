// End-to-end tests of the Reserve button (Task 7) with the scripted model (stub-model.js).
// "npm run dev -- --env test" must run. The reservation runs in a window on the shop's
// origin. Three tests hold one unit of Sonar SX-200 (stock 4) for 15 minutes, so one dev
// server takes one run of this file in 15 minutes. Restart dev before a second run.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const ITEM = "sx-200";

function watchConsole(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return errors;
}

// Count every page that opens in the browser context after this call.
function watchPopups(page) {
  const opened = [];
  page.context().on("page", (popup) => opened.push(popup));
  return opened;
}

async function availableStock(request, id = ITEM) {
  const response = await request.get(`${VOLTA}/api/items`);
  expect(response.status()).toBe(200);
  const { items } = await response.json();
  return items.find((entry) => entry.id === id).stock;
}

// Ask Volta Audio for an offer and allow its card. Return the confirmed row.
async function confirmedRow(page) {
  // The main agent calls only Volta Audio (three-shops.spec.js covers all shops).
  await installStubModel(page, { shops: ["volta_audio"] });
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  await page.locator("#agent-app .ns-consent").filter({ hasText: "Volta Audio" })
    .getByRole("button", { name: "Allow", exact: true }).click();
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#ns-send")).toHaveText("Send");
  return row;
}

// Click Reserve and return the shop's window, once it shows the offer.
async function openReserveWindow(page, row) {
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  const popup = await popupEvent;
  await expect(popup.getByRole("button", { name: "Confirm reservation" })).toBeVisible();
  return popup;
}

test("Reserve opens exactly one popup, on the selected shop origin", async ({ page }) => {
  const errors = watchConsole(page);
  const row = await confirmedRow(page);
  const opened = watchPopups(page);
  const popup = await openReserveWindow(page, row);
  // While the window is open, every Reserve button is disabled, so a second click
  // opens no second window.
  await expect(row.getByRole("button", { name: "Reserve" })).toBeDisabled();
  expect(new URL(popup.url()).origin).toBe(VOLTA);
  expect(new URL(popup.url()).pathname).toMatch(/^\/bridge\/action-bridge(\.html)?$/);
  // The window shows the offer from the shop's own server.
  await expect(popup.locator(".reserve-summary")).toContainText("Sonar SX-200");
  await expect(popup.locator(".reserve-summary")).toContainText(await row.getAttribute("data-ref"));
  // The chat shows no card of its own for the window.
  await expect(page.locator("#agent-app .ns-action-window")).toHaveCount(0);
  await popup.getByRole("button", { name: "Cancel" }).click();
  await expect(row.locator(".reserve-note")).toHaveText("You cancelled. Nothing was reserved.");
  expect(opened).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("after Confirm in the popup the comparison row shows reserved", async ({ page, request }) => {
  const row = await confirmedRow(page);
  const before = await availableStock(request);
  const popup = await openReserveWindow(page, row);
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await closed;
  await expect(row).toHaveAttribute("data-reserved", /^RSV-[A-Z0-9]{8}$/);
  const id = await row.getAttribute("data-reserved");
  await expect(row.locator('[data-cell="reserve"]')).toHaveText(`Reserved: ${id}`);
  await expect(row.getByRole("button", { name: "Reserve" })).toHaveCount(0);
  expect(await availableStock(request)).toBe(before - 1);
  // The reservation stays when the page checks the offers again.
  await page.locator("#ns-input").fill("Please check the offers again.");
  await page.locator("#ns-send").click();
  await expect(page.locator("#ns-send")).toHaveText("Send");
  await expect(row).toHaveAttribute("data-reserved", id);
});

test("closing the popup without Confirm leaves stock unchanged", async ({ page, request }) => {
  const row = await confirmedRow(page);
  const before = await availableStock(request);
  const popup = await openReserveWindow(page, row);
  await popup.close();
  await expect(row.locator(".reserve-note")).toHaveAttribute("data-status", "window_closed");
  await expect(row.getByRole("button", { name: "Reserve" })).toBeEnabled();
  expect(await availableStock(request)).toBe(before);
});

test("closing the popup before the bridge answers gives the Reserve button back without the 2-minute wait", async ({ page, request }) => {
  const row = await confirmedRow(page);
  const before = await availableStock(request);
  // The window gets a page without the bridge, so nothing in it answers the page.
  await page.context().route(`${VOLTA}/bridge/action-bridge*`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>No bridge</title>" }));
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Reserve" }).click();
  await (await popupEvent).close();
  await expect(row.locator(".reserve-note")).toHaveAttribute("data-status", "window_closed", { timeout: 5_000 });
  await expect(row.getByRole("button", { name: "Reserve" })).toBeEnabled();
  expect(await availableStock(request)).toBe(before);
});

test("a signed refusal reaches the page at once and the row shows the reason", async ({ page, request }) => {
  const row = await confirmedRow(page);
  const ref = await row.getAttribute("data-ref");
  // Someone reserves the same offer first, directly at the shop.
  const first = await request.post(`${VOLTA}/api/reservations`, { data: { ref } });
  expect(first.status()).toBe(201);
  const before = await availableStock(request);
  const popup = await openReserveWindow(page, row);
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  // The shop signed the refusal, so the window gives it to the page without waiting for
  // "Close": the ledger needs the signed answer also when the buyer closes the window.
  await closed;
  await expect(row.locator(".reserve-note")).toHaveAttribute("data-status", "duplicate");
  await expect(row.locator(".reserve-note")).toHaveText("This offer is already reserved.");
  expect(await availableStock(request)).toBe(before);
});

test("the bridge shares reserve_offer with the comparison page only", async ({ page }) => {
  const catalogOf = () => page.evaluate(async (volta) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${volta}/bridge/action-bridge.html`, "Volta Audio");
    await client.connect();
    try {
      return (await client.request("catalog")).map((entry) => entry.name);
    } finally {
      client.dispose();
    }
  }, VOLTA);
  await page.goto("/");
  expect(await catalogOf()).toContain("reserve_offer");
  // The Volta Audio page itself is another caller.
  await page.goto(`${VOLTA}/`);
  const own = await catalogOf();
  expect(own).toContain("get_offer");
  expect(own).not.toContain("reserve_offer");
});

test("the bridge refuses reserve_offer in a hidden frame", async ({ page }) => {
  await page.goto("/");
  const outcome = await page.evaluate(async (volta) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${volta}/bridge/action-bridge.html`, "Volta Audio");
    await client.connect();
    try {
      const catalog = await client.request("catalog");
      const value = await client.request("execute", { name: "reserve_offer", args: { ref: "ABCDEFGH" }, requestId: crypto.randomUUID() });
      return { catalog: catalog.map((entry) => entry.name), value };
    } catch (error) {
      return { error: String(error.message) };
    } finally {
      client.dispose();
    }
  }, VOLTA);
  expect(outcome.error).toBe("This action requires its own confirmation window.");
});

test("a reserved row stays reserved after its offer expires", async ({ page }) => {
  await page.clock.install({ time: new Date() });
  const row = await confirmedRow(page);
  const popup = await openReserveWindow(page, row);
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await closed;
  await expect(row).toHaveAttribute("data-reserved", /^RSV-[A-Z0-9]{8}$/);
  const id = await row.getAttribute("data-reserved");

  await page.clock.fastForward(31 * 60_000);

  // The countdown ran and saw the expiry.
  await expect(row.locator(".expiry")).toHaveAttribute("data-expired", "true");
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(row).toHaveAttribute("data-reserved", id);
  await expect(row.locator('[data-cell="reserve"]')).toHaveText(`Reserved: ${id}`);
  // The ledger takes the expired offer together with the shop's signed answer, so "Record" stays on.
  await expect(page.getByRole("button", { name: "Record promises in the ledger" })).toBeEnabled();
});

test("the limit of open reservations shows its reason in the window and in the row", async ({ page }) => {
  const row = await confirmedRow(page);
  const popup = await openReserveWindow(page, row);
  await page.context().route(`${VOLTA}/api/reservations`, (route) =>
    route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "too_many_reservations" }) }));
  await popup.getByRole("button", { name: "Confirm reservation" }).click();
  await expect(popup.locator(".reserve-refusal")).toContainText("You already hold several units at Volta Audio.");
  await popup.getByRole("button", { name: "Close" }).click();
  await expect(row.locator(".reserve-note")).toHaveAttribute("data-status", "too_many_reservations");
  await expect(row.locator(".reserve-note")).toContainText("You already hold several units at this shop.");
});
