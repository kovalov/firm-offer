// Failure cases of spec section 6 on the unchanged runtime (Task 8), with the scripted
// model (stub-model.js) and the test shops in tests/e2e/fixtures/sites.
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// The scripted model writes "One shop made a firm offer." for every test shop. The text
// is false on purpose: each row state must come from the runtime trace and the signed
// offers, never from a model's text.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

const VOLTA = "http://127.0.0.1:8791";
const BROKEN = "http://127.0.0.1:8794";
const LOOP = "http://127.0.0.1:8795";
const OUTSIDER = "http://127.0.0.1:8796";
const ECHO_TWO = "http://127.0.0.1:8797";
const ECHO_THREE = "http://127.0.0.1:8798";

const NAMES = {
  [VOLTA]: "Volta Audio",
  [BROKEN]: "Broken Shop",
  [LOOP]: "Loop Shop",
  [OUTSIDER]: "Outsider Shop",
  [ECHO_TWO]: "Echo Two Shop",
  [ECHO_THREE]: "Echo Three Shop",
};

function watchRequests(page) {
  const urls = [];
  page.on("request", (request) => urls.push(request.url()));
  return urls;
}

// The runtime trace events of the last message, without the stream updates.
async function traceEvents(page) {
  return page.evaluate(() => window.__nsweb.trace.events
    .filter((event) => event.phase !== "update")
    .map(({ kind, phase, status, origin, peerOrigin, target, tool, decision, error }) =>
      ({ kind, phase, status, origin, peerOrigin, target, tool, decision, error })));
}

/**
 * Send one request that calls these shop tools in this order. Answer each consent card
 * with the button in decisions (by shop origin), or "Allow". Return the list of shops
 * that showed a card, in order.
 */
async function ask(page, shops, decisions = {}, { afterStub } = {}) {
  await installStubModel(page, { shops });
  // A route added later runs first, so afterStub can answer some model calls itself.
  await afterStub?.();
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await page.getByLabel("Product").fill("Sonar SX-200");
  await page.getByLabel("Delivery city").selectOption("Kyiv");
  await page.getByRole("button", { name: "Find firm offers" }).click();
  const carded = [];
  const send = page.locator("#ns-send");
  const open = page.locator("#agent-app .ns-consent").filter({ has: page.locator(".ns-consent-actions") });
  // The turn starts: the runtime replaces its Send button.
  await expect(send).not.toHaveText("Send");
  // Answer the cards one at a time until the turn ends.
  for (;;) {
    await expect.poll(async () => (await open.count()) > 0 || (await send.textContent()) === "Send", { timeout: 60_000 }).toBe(true);
    if ((await open.count()) === 0) break;
    const card = open.first();
    const text = await card.textContent();
    const origin = Object.keys(NAMES).find((key) => text.includes(NAMES[key]));
    carded.push(origin);
    await card.getByRole("button", { name: decisions[origin] ?? "Allow", exact: true }).click();
  }
  await expect(page.locator("#results-rows tr").first()).toBeVisible();
  return carded;
}

function row(page, origin) {
  return page.locator(`#results-rows tr[data-shop="${origin}"]`);
}

async function expectUnconfirmed(page, origin, reason) {
  await expect(row(page, origin)).toHaveAttribute("data-state", "unconfirmed");
  await expect(row(page, origin)).toHaveAttribute("data-reason", reason);
  await expect(row(page, origin).locator('[data-cell="state"]')).toHaveText("Not confirmed");
  await expect(row(page, origin).getByRole("button", { name: "Reserve" })).toHaveCount(0);
}

test("broken network: visible error, row unconfirmed", async ({ page }) => {
  await ask(page, ["volta_audio", "fixture_broken"]);
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expectUnconfirmed(page, BROKEN, "shop_unreachable");
  await expect(row(page, BROKEN).locator('[data-cell="note"]')).toHaveText("The shop did not answer.");
  const events = await traceEvents(page);
  const fetch = events.find((event) => event.kind === "remote_fetch" && event.phase === "end" && event.peerOrigin === "127.0.0.1:8794");
  expect(fetch.status).toBe("error");
  expect(fetch.error).toContain("No front-man");
});

test("self-calling network: visible error, not success", async ({ page }) => {
  await ask(page, ["fixture_loop"]);
  // The runtime removed the network's call to itself. The shop's agent still answered
  // "One shop made a firm offer", and the row must not believe it.
  const events = await traceEvents(page);
  expect(events).toContainEqual(expect.objectContaining({
    kind: "composition_skip", origin: "127.0.0.1:8795", target: `${LOOP}/fixture_loop`,
  }));
  await expectUnconfirmed(page, LOOP, "skipped_by_runtime");
  await expect(row(page, LOOP).locator('[data-cell="note"]')).toContainText("stopped the call");
});

test("origin not in allowed_peers: visible error, no request to that origin", async ({ page }) => {
  const requests = watchRequests(page);
  await ask(page, ["volta_audio", "fixture_outsider"]);
  await expectUnconfirmed(page, OUTSIDER, "shop_unreachable");
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  expect(requests.filter((url) => url.startsWith(OUTSIDER))).toEqual([]);
  const events = await traceEvents(page);
  const call = events.find((event) => event.kind === "tool" && event.phase === "end" && event.tool === "fixture_outsider");
  expect(call.status).toBe("error");
  expect(call.error).toContain("is not in firm_offer_desk's allowed_peers");
});

test("fifth shop over the 4-call limit: row unconfirmed with reason skipped_by_runtime", async ({ page }) => {
  const requests = watchRequests(page);
  const carded = await ask(page, ["volta_audio", "fixture_loop", "fixture_echo_two", "fixture_echo_three", "fixture_broken"]);
  // The limit comes before the card: the fifth shop gets no card and no request.
  expect(carded).toEqual([VOLTA, LOOP, ECHO_TWO, ECHO_THREE]);
  expect(requests.filter((url) => url.startsWith(BROKEN))).toEqual([]);
  await expectUnconfirmed(page, BROKEN, "skipped_by_runtime");
  const events = await traceEvents(page);
  expect(events).toContainEqual(expect.objectContaining({ kind: "composition_limit", target: `${BROKEN}/fixture_broken` }));
  await expect(row(page, VOLTA)).toHaveAttribute("data-state", "confirmed");
  await expectUnconfirmed(page, ECHO_TWO, "no_offer_ref");
  await expectUnconfirmed(page, ECHO_THREE, "no_offer_ref");
});

test("a declined card gives its place in the limit back", async ({ page }) => {
  // The first card is declined before the fifth call starts. The fifth shop then gets
  // the free place and its own card.
  const carded = await ask(
    page,
    ["fixture_echo_three", "fixture_loop", "fixture_echo_two", "volta_audio", "fixture_broken"],
    { [ECHO_THREE]: "Decline" },
  );
  expect(carded).toContain(BROKEN);
  await expectUnconfirmed(page, ECHO_THREE, "consent_declined");
  await expectUnconfirmed(page, BROKEN, "shop_unreachable");
  const events = await traceEvents(page);
  expect(events.filter((event) => event.kind === "composition_limit")).toEqual([]);
});

test("no failed or refused shop shows as confirmed", async ({ page }) => {
  await ask(page, ["volta_audio", "fixture_loop", "fixture_echo_two", "fixture_outsider", "fixture_broken"]);
  const states = await page.locator("#results-rows tr").evaluateAll((rows) =>
    Object.fromEntries(rows.map((tr) => [tr.dataset.shop, tr.dataset.state])));
  const confirmed = Object.entries(states).filter(([, state]) => state === "confirmed").map(([shop]) => shop);
  expect(confirmed).toEqual([VOLTA]);
});

test("a shop network that fails while it runs: remote_call error, row unconfirmed", async ({ page }) => {
  // The model router fails for the shop's agent only. The shop's network then ends with
  // an error after the call started.
  const failShopModel = () => page.route("**/v1/chat/completions", async (route) => {
    const tools = (route.request().postDataJSON()?.tools ?? []).map((tool) => tool.function?.name);
    if (route.request().method() === "POST" && tools.includes("website_request_offer")) {
      await route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: { message: "Test failure of the shop's model call." } }) });
      return;
    }
    await route.fallback();
  });
  await ask(page, ["volta_audio"], {}, { afterStub: failShopModel });
  const events = await traceEvents(page);
  const call = events.find((event) => event.kind === "remote_call" && event.phase === "end" && event.peerOrigin === "127.0.0.1:8791");
  expect(call.status).toBe("error");
  await expectUnconfirmed(page, VOLTA, "shop_unreachable");
});
