// End-to-end tests for the user key path (BYOK) with the scripted model (stub-model.js).
// "npm run dev" must run. The visitor enters a test key in the runtime settings. Then the
// stub answers the model requests at the address of llm_router.byok_router, so no request
// leaves the browser. A fallback route stops any other request to the model provider.
//
// The tests make sure that:
// - with a user key, every model call goes to byok_router with the key.
// - no request to a shop origin or to the publisher proxy contains the key.
// - the shop networks run on the router of the comparison site.

import { test, expect } from "@playwright/test";
import { installStubModel } from "./stub-model.js";

// A test value, not a secret. The prefix is not one that the runtime knows
// (providerForApiKey), so the runtime sends the key to byok_router of the site.
const USER_KEY = "fo-e2e-test-byok-key-NOT-A-SECRET-7Q3M9X2K";
const VOLTA = "http://127.0.0.1:8791";

// The forms of the key that a request can carry.
const KEY_FORMS = [USER_KEY, encodeURIComponent(USER_KEY), Buffer.from(USER_KEY).toString("base64")];

function containsKey(text) {
  return KEY_FORMS.some((form) => String(text ?? "").includes(form));
}

// True when a recorded request carries the key in its URL, headers or body.
function carriesKey(record) {
  return containsKey(record.url) || containsKey(JSON.stringify(record.headers)) || containsKey(record.body);
}

function isModelCall(record) {
  return record.method === "POST" && new URL(record.url).pathname.endsWith("/chat/completions");
}

function toolNames(record) {
  try {
    return (JSON.parse(record.body).tools ?? []).map((tool) => tool.function?.name).filter(Boolean);
  } catch {
    return [];
  }
}

// Record every request of the browser context, with all its headers.
function recordRequests(context) {
  const pending = [];
  context.on("request", (request) => {
    pending.push(
      request.allHeaders().then((headers) => ({
        url: request.url(),
        method: request.method(),
        headers,
        body: request.postData() ?? "",
      })),
    );
  });
  return async () => Promise.all(pending);
}

// Stop and record any request to the model provider that the stub does not answer.
// The stub routes of the page come first, so this route sees only the other requests.
async function blockProvider(context) {
  const escaped = [];
  await context.route(/^https:\/\/([a-z0-9-]+\.)*otari\.ai\//, async (route) => {
    escaped.push(route.request().url());
    await route.abort();
  });
  return escaped;
}

async function readManifest(page) {
  return page.evaluate(async () => (await fetch("/agent-manifest.json", { cache: "no-store" })).json());
}

// Fill the form and send it, answer each shop's card with Allow (the cards come one at a
// time) and wait until the turn is over and the Volta Audio row is confirmed. So the
// request reaches every shop in allowed_peers, and the key checks cover all of them.
async function askVolta(page) {
  await page.getByLabel("Product").fill("Sonar SX-200");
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
  const row = page.locator(`#results-rows tr[data-shop="${VOLTA}"]`);
  await expect(row).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#results-rows tr")).toHaveCount(3);
}

// Open the page, enter the user key in the runtime settings, apply it (the page reloads),
// then run one request to Volta Audio. Return the manifest, the active router and the
// recorded requests.
async function runWithUserKey(page, context) {
  const escaped = await blockProvider(context);
  const requests = recordRequests(context);
  await installStubModel(page);
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  const manifest = await readManifest(page);

  const settings = page.locator("#agent-app details.ns-settings");
  if (!(await settings.evaluate((element) => element.open))) await settings.locator("summary").first().click();
  await page.locator("#ns-key").fill(USER_KEY);
  await Promise.all([page.waitForEvent("load"), page.locator("#ns-apply").click()]);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  const router = await page.evaluate(() => ({ ...window.__nsweb.engine.userRouter }));

  await askVolta(page);
  return { manifest, router, records: await requests(), escaped };
}

// Run one request to Volta Audio without a user key, on the router that the site pays for.
async function runWithoutKey(page, context) {
  const escaped = await blockProvider(context);
  const requests = recordRequests(context);
  await installStubModel(page);
  await page.goto("/");
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  const manifest = await readManifest(page);
  const router = await page.evaluate(() => ({ ...window.__nsweb.engine.userRouter }));
  await askVolta(page);
  return { manifest, router, records: await requests(), escaped };
}

test("with a user key, model calls go to byok_router with Authorization", async ({ page, context }) => {
  const { manifest, router, records, escaped } = await runWithUserKey(page, context);
  const byokRouter = manifest.llm_router.byok_router;
  expect(byokRouter).toBe("https://api.otari.ai/api/v1");
  expect(router).toMatchObject({ baseUrl: byokRouter, publisherFunded: false, mock: false });

  const calls = records.filter(isModelCall);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.url).toBe(`${byokRouter}/chat/completions`);
    expect(call.headers.authorization).toBe(`Bearer ${USER_KEY}`);
  }
  expect(escaped).toEqual([]);
});

test("no request to any shop origin contains the key", async ({ page, context }) => {
  const { manifest, records } = await runWithUserKey(page, context);
  const shops = manifest.allowed_peers.map((peer) => new URL(peer).origin);
  expect(shops).toContain(VOLTA);

  const shopRequests = records.filter((record) => shops.includes(new URL(record.url).origin));
  // The run reached the shop: its bridge created and read a signed offer.
  expect(shopRequests.some((record) => record.method === "POST" && new URL(record.url).pathname === "/api/offers")).toBe(true);
  expect(shopRequests.some((record) => record.method === "GET" && new URL(record.url).pathname.startsWith("/api/offers/"))).toBe(true);
  expect(shopRequests.filter(carriesKey).map((record) => `${record.method} ${record.url}`)).toEqual([]);
});

test("no request to the publisher proxy carries the user key", async ({ page, context }) => {
  const { manifest, records } = await runWithUserKey(page, context);
  expect(manifest.llm_router.publisher_funded).toBe(true);
  const proxy = new URL(manifest.llm_router.base_url).origin;

  // The API routes are on the comparison site's own origin. On local hosts the runtime also
  // keeps the key in a cookie there (Path=/), so the static files of the site get the cookie.
  // The API requests that go to the Worker must carry no cookie and no other form of the key.
  // The Pages Function also removes the Cookie header (tests/unit/api-forward.test.js).
  const API_PATHS = ["/v1/", "/ledger/", "/mcp", "/a2a"];
  const proxyRequests = records.filter((record) => {
    const url = new URL(record.url);
    return url.origin === proxy && API_PATHS.some((prefix) => url.pathname.startsWith(prefix));
  });
  expect(proxyRequests.length).toBeGreaterThan(0);
  expect(proxyRequests.filter((record) => "cookie" in record.headers).map((record) => `${record.method} ${record.url}`)).toEqual([]);
  expect(proxyRequests.filter(carriesKey).map((record) => `${record.method} ${record.url}`)).toEqual([]);
  // With a user key, the site's own router gets no model call at all.
  expect(proxyRequests.filter(isModelCall).map((record) => record.url)).toEqual([]);
});

test("without a user key, model calls go to the publisher proxy with no Authorization", async ({ page, context }) => {
  // Control for the test above: it shows that the proxy address is the one the page uses
  // when the site pays.
  const { manifest, router, records, escaped } = await runWithoutKey(page, context);
  const proxyBase = manifest.llm_router.base_url;
  expect(router).toMatchObject({ baseUrl: proxyBase, publisherFunded: true });

  const calls = records.filter(isModelCall);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.url).toBe(`${proxyBase}/chat/completions`);
    expect(call.headers.authorization).toBeUndefined();
  }
  expect(escaped).toEqual([]);
});

test("shop networks run on the caller's router", async ({ page, context }) => {
  const { manifest, records, escaped } = await runWithUserKey(page, context);
  const byokRouter = manifest.llm_router.byok_router;
  const shops = manifest.allowed_peers.map((peer) => new URL(peer).origin);
  const calls = records.filter(isModelCall);

  // All model calls go to one address: the router of the comparison site.
  expect([...new Set(calls.map((call) => call.url))]).toEqual([`${byokRouter}/chat/completions`]);
  // The shop agent (it has website_request_offer) and the main agent both made calls there.
  expect(calls.some((call) => toolNames(call).includes("website_request_offer"))).toBe(true);
  expect(calls.some((call) => toolNames(call).includes("website_check_offers"))).toBe(true);
  // No shop origin got a model call or a request for its own router.
  expect(records.filter((record) => shops.includes(new URL(record.url).origin) && isModelCall(record)).map((record) => record.url)).toEqual([]);
  expect(escaped).toEqual([]);
});
