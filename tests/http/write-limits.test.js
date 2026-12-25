// HTTP tests of the write limits for one visitor (shared/write-limit.js): new offers of a shop,
// and promises and signed answers in the ledger. The ledger requests go through the comparison
// site, as in production, so these tests also show that the Worker gets the visitor's address.

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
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

/** Start a shop that publishes a key and counts the requests. */
async function startKeyServer() {
  const jwk = await newSigningJwk();
  let count = 0;
  const server = http.createServer((request, response) => {
    count += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests: () => count,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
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

describe("the key requests of the Worker", () => {
  let worker;
  let site;
  let shop;
  let pinned;
  const name = `${WORKER_NAME}-keys`;

  before(async () => {
    shop = await startKeyServer();
    pinned = await newSigningJwk();
    worker = await startWorker(
      {
        COMPARE_ORIGINS: COMPARE,
        ALLOW_LOCAL_HTTP_SHOPS: "true",
        VISITOR_WRITES_PER_DAY: "2",
        SHOP_KEYS: JSON.stringify({ "https://pinned.example": { keys: [{ kid: "k1", kty: pinned.kty, crv: pinned.crv, x: pinned.x }] } }),
      },
      { name },
    );
    site = await startCompare({ inspectorPort: await freePort(), port: await freePort(), service: name });
  });
  after(async () => {
    await site?.stop();
    await worker?.stop();
    await shop?.stop();
  });

  const unsigned = (origin, fields = {}) => ({ statement: { shop: origin, ...fields }, signature: "A".repeat(86), kid: "k1" });

  test("a delivery report for a promise that is not in the ledger sends no key request", async () => {
    const before = shop.requests();
    for (const fields of [{}, { ref: "7KQ2MXRA" }, { ref: { $: 1 } }]) {
      const response = await post(`${worker.origin}/ledger/deliveries`, { report: unsigned(shop.origin, fields) }, newVisitor());
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: "promise_not_found" });
    }
    assert.equal(shop.requests(), before);
  });

  test("false delivery reports for a known promise over a limit send no key request", async () => {
    const statement = { v: 1, kind: "offer", ref: "7KQ2MXRB", shop: shop.origin, item: { id: "sx-200", title: "Sonar" }, delivery_date: "2036-12-01" };
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${shop.origin}', '7KQ2MXRB', '${JSON.stringify(statement)}', 'sig', '2026-12-08T10:01:00.000Z')`,
    );
    const visitor = newVisitor();
    const before = shop.requests();
    const send = (who) => post(`${worker.origin}/ledger/deliveries`, { report: unsigned(shop.origin, { ref: "7KQ2MXRB" }) }, who);
    assert.deepEqual([(await send(visitor)).status, (await send(visitor)).status], [422, 422]);
    const limited = await send(visitor);
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: "too_many_requests" });
    assert.match(limited.headers.get("retry-after"), /^[1-9]\d*$/);
    assert.equal(shop.requests(), before + 2);

    // The servers of several shops can have one address, so each shop has its own count.
    const other = await startKeyServer();
    try {
      await worker.query(
        `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${other.origin}', '7KQ2MXRC', '${JSON.stringify({ ...statement, ref: "7KQ2MXRC", shop: other.origin })}', 'sig', '2026-12-08T10:01:00.000Z')`,
      );
      const response = await post(`${worker.origin}/ledger/deliveries`, { report: unsigned(other.origin, { ref: "7KQ2MXRC" }) }, visitor);
      assert.equal(response.status, 422);
    } finally {
      await other.stop();
    }
  });

  test("a stock change of an item that is not a demo item sends no key request", async () => {
    const before = shop.requests();
    for (const fields of [{}, { item_id: "echo-mini" }, { item_id: { toString: 1 } }]) {
      const response = await post(`${worker.origin}/ledger/stock-changes`, { change: unsigned(shop.origin, fields) }, newVisitor());
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: "not_a_demo_item" });
    }
    assert.equal(shop.requests(), before);
  });

  test("verify_offer over a limit sends no key request, for this visitor only", async () => {
    const verify = async (origin, visitor) => {
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "verify_offer", arguments: { offer: unsigned(origin) } } };
      const response = await post(`${site.origin}/mcp`, body, visitor);
      assert.equal(response.status, 200);
      return (await response.json()).result;
    };
    const visitor = newVisitor();
    const before = shop.requests();
    assert.equal((await verify(shop.origin, visitor)).isError, false);
    assert.equal((await verify(shop.origin, visitor)).isError, false);
    const limited = await verify(shop.origin, visitor);
    assert.equal(limited.isError, true);
    assert.match(limited.content[0].text, /too many .*try again in \d+ seconds/i);
    assert.equal(shop.requests(), before + 2);
    // A stored key needs no request, so these checks have no limit.
    for (let i = 0; i < 4; i += 1) assert.equal((await verify("https://pinned.example", visitor)).isError, false);
    assert.equal((await verify(shop.origin, newVisitor())).isError, false);
  });
});
