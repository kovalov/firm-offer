// website_request_offer and website_request_options of a signing shop take the product words and the city. The code of the
// shop finds the item, so the agent has no step between the request and the offer.
import { test, expect } from "@playwright/test";
import { environmentOrigins } from "../../scripts/origins.mjs";
import { readFileSync } from "node:fs";
import { installStubModel } from "./stub-model.js";
import { sendForm } from "./run-record.js";

const { compare: COMPARE, volta: VOLTA } = environmentOrigins(JSON.parse(readFileSync(new URL("../../sites.config.json", import.meta.url), "utf8")), "test");

/** Call request_offer, or another action, through the bridge of Volta Audio, as the shop agent does. */
async function requestOffer(page, args, action = "request_offer") {
  // A static file of the comparison site, so no other bridge of the page starts at the same time.
  if (page.url() === "about:blank") await page.goto(`${COMPARE}/links.json`);
  return page.evaluate(async ([volta, input, name]) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${volta}/bridge/action-bridge.html`, "Volta Audio");
    await client.connect();
    try {
      return await client.request("execute", { name, args: input, requestId: crypto.randomUUID() });
    } finally {
      client.dispose();
    }
  }, [VOLTA, args, action]);
}

test("the shop finds the item by its name and signs the offer for the city", async ({ page }) => {
  const { ref, kind } = await requestOffer(page, { product: "halo h3", city: "Lviv" });
  expect(kind).toBe("offer");
  const { statement } = await (await page.request.get(`${VOLTA}/api/offers/${ref}`)).json();
  expect(statement.item.id).toBe("halo-h3");
  expect(statement.city).toBe("Lviv");
});

test("the shop finds the item by its name for the delivery options too", async ({ page }) => {
  const { ref, kind, count } = await requestOffer(page, { product: "Halo H3", city: "Kyiv" }, "request_options");
  expect({ kind, count }).toEqual({ kind: "offer", count: 2 });
  const { statement } = await (await page.request.get(`${VOLTA}/api/offers/${ref}`)).json();
  expect(statement.item.id).toBe("halo-h3");
  expect(await requestOffer(page, { product: "Halo H3 headphones", city: "Kyiv" }, "request_options")).toEqual({
    kind: "near_items", items: [{ id: "halo-h3", title: "Halo H3", price_eur: 149 }],
  });
});

test("a name that is not exact signs nothing and gives the items that are near", async ({ page }) => {
  const posts = [];
  page.on("request", (request) => request.method() === "POST" && request.url().startsWith(VOLTA) && posts.push(request.url()));
  const near = await requestOffer(page, { product: "Halo H3 headphones", city: "Kyiv" });
  // Not a refusal with ok false: the agent tells the visitor the reason of a refusal and stops.
  expect(near).toEqual({ kind: "near_items", items: [{ id: "halo-h3", title: "Halo H3", price_eur: 149 }] });
  const unknown = await requestOffer(page, { product: "Zzyzx", city: "Kyiv" });
  expect(unknown).toEqual({ ok: false, reason: "No item in the Volta Audio catalog matches these words.", field: "product" });
  expect(posts).toEqual([]);
});

for (const [action, path] of [["request_offer", "/api/offers"], ["request_options", "/api/offer-options"]]) {
  test(`${action} over the limit of a visitor tells the agent when to try again`, async ({ page }) => {
    let wait = "40";
    await page.context().route(`${VOLTA}${path}`, (route) =>
      route.fulfill({ status: 429, headers: { "retry-after": wait }, contentType: "application/json", body: '{"error":"too_many_requests"}' }));
    const text = (when) => `Volta Audio got too many requests from your network and signed no offer. Try again ${when}.`;
    expect(await requestOffer(page, { product: "Halo H3", city: "Kyiv" }, action)).toEqual({ ok: false, reason: text("in one minute"), code: "too_many_requests" });
    wait = "3600";
    expect(await requestOffer(page, { product: "Halo H3", city: "Kyiv" }, action)).toEqual({ ok: false, reason: text("after 00:00 UTC"), code: "too_many_requests" });
  });
}

test("the shop agent asks for the offer in its first step", async ({ page }) => {
  await installStubModel(page, { product: "Halo H3" });
  await page.goto(COMPARE);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await sendForm(page, { product: "Halo H3", city: "Kyiv" });
  await expect(page.locator(`#results-rows tr[data-shop="${VOLTA}"]`)).toHaveAttribute("data-state", "confirmed");
  const calls = await page.evaluate((host) => window.__nsweb.trace.events
    .filter((event) => event.kind === "tool" && event.phase === "end" && event.origin === host)
    .map((event) => [event.tool, event.args]), new URL(VOLTA).host);
  expect(calls).toEqual([["website_request_offer", { product: "Halo H3", city: "Kyiv" }]]);
});

test("the agent asks again with the title when the buyer's words are not the exact name", async ({ page }) => {
  await installStubModel(page, { product: "Halo H3 headphones" });
  await page.goto(COMPARE);
  await expect(page.locator("#assistant-status")).toHaveText("Assistant connected to this page.");
  await sendForm(page, { product: "Halo H3 headphones", city: "Kyiv" });
  await expect(page.locator(`#results-rows tr[data-shop="${VOLTA}"]`)).toHaveAttribute("data-state", "confirmed");
});
