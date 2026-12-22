// HTTP tests of the write limits for one visitor (shared/write-limit.js): new offers of a shop,
// and promises and signed answers in the ledger. The ledger requests go through the comparison
// site, as in production, so these tests also show that the Worker gets the visitor's address.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { startCompare, startShop } from "./harness.mjs";
import { freePort, startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const WORKER_NAME = "firm-offer-api-write-limits-test";

let visitors = 0;
function newVisitor() {
  visitors += 1;
  return `198.51.100.${visitors}`;
}

function post(url, body, visitor, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": visitor, ...headers },
    body: JSON.stringify(body),
  });
}

async function expectLimited(response, seconds) {
  assert.equal(response.status, 429, await response.clone().text());
  assert.deepEqual(await response.json(), { error: "too_many_requests" });
  assert.equal(response.headers.get("retry-after"), String(seconds));
}

describe("the limits of new offers", () => {
  let shop;
  // 10:00:20 UTC on a later day: 40 seconds before the next minute, 50,380 before the next day.
  const start = Date.parse(`${new Date(Date.now() + 10 * 24 * 60 * 60_000).toISOString().slice(0, 10)}T10:00:20.000Z`);

  before(async () => {
    shop = await startShop("volta", {
      inspectorPort: await freePort(), port: await freePort(), testClock: true, writeLimits: { minute: 2, day: 3 },
    });
  });
  after(async () => shop?.stop());

  for (const path of ["/api/offers", "/api/offer-options"]) {
    test(`POST ${path} over a limit gets 429 with Retry-After and signs nothing`, async () => {
      const visitor = newVisitor();
      const ask = (minute, who = visitor, city = "Kyiv") =>
        post(`${shop.origin}${path}`, { item_id: "halo-h3", city }, who, { "x-test-now": new Date(start + minute * 60_000).toISOString() });
      // A bad request does not count.
      assert.equal((await ask(0, visitor, "Atlantis")).status, 400);
      assert.equal((await ask(0)).status, 201);
      assert.equal((await ask(0)).status, 201);
      await expectLimited(await ask(0), 40);
      assert.equal((await ask(0, newVisitor())).status, 201);
      assert.equal((await ask(1)).status, 201);
      await expectLimited(await ask(1), 24 * 3600 - (10 * 3600 + 60 + 20));
    });
  }
});

describe("the limits of the ledger", () => {
  let worker;
  let site;

  before(async () => {
    worker = await startWorker(
      { COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true", VISITOR_WRITES_PER_DAY: "2" },
      { name: WORKER_NAME },
    );
    site = await startCompare({ inspectorPort: await freePort(), port: await freePort(), service: WORKER_NAME });
  });
  after(async () => {
    await site?.stop();
    await worker?.stop();
  });

  for (const [path, field] of [["/ledger/promises", "envelope"], ["/ledger/answers", "answer"]]) {
    test(`POST ${path} over a limit gets 429 with CORS, for this visitor only`, async () => {
      const visitor = newVisitor();
      const send = (who) => post(`${site.origin}${path}`, { [field]: { statement: {} } }, who, { Origin: COMPARE });
      // Refused envelopes count too: the check of an envelope can make a key request.
      assert.equal((await send(visitor)).status, 422);
      assert.equal((await send(visitor)).status, 422);
      const limited = await send(visitor);
      assert.equal(limited.status, 429);
      assert.deepEqual(await limited.json(), { error: "too_many_requests" });
      assert.match(limited.headers.get("retry-after"), /^[1-9]\d*$/);
      assert.equal(limited.headers.get("access-control-allow-origin"), COMPARE);
      assert.equal((await send(newVisitor())).status, 422);
    });
  }

  test("reading the ledger has no limit", async () => {
    const visitor = newVisitor();
    for (let i = 0; i < 4; i += 1) {
      const response = await fetch(`${site.origin}/ledger/promises?shop=https://voltaudio-shop.pages.dev`, { headers: { "CF-Connecting-IP": visitor } });
      assert.equal(response.status, 200);
    }
  });
});
