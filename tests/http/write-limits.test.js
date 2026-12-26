// HTTP tests of the write limits for one visitor (shared/write-limit.js): new offers of a shop,
// and promises and signed answers in the ledger. The ledger requests go through the comparison
// site, as in production, so these tests also show that the Worker gets the visitor's address.

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { signDelivery, signStatement } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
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

/** Start a shop that publishes its keys and counts the requests. A test can change status, keys and gate. */
async function startKeyServer() {
  const jwk = await newSigningJwk();
  let count = 0;
  const shop = { status: 200, keys: { k1: jwk }, gate: null };
  const server = http.createServer(async (request, response) => {
    count += 1;
    await shop.gate;
    response.writeHead(shop.status, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: Object.entries(shop.keys).map(([kid, { kty, crv, x }]) => ({ kid, kty, crv, x })) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(shop, {
    origin: `http://127.0.0.1:${server.address().port}`,
    jwk,
    requests: () => count,
    stop: () => new Promise((resolve) => server.close(resolve)),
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

  /** Start a shop with one recorded promise. The key request of the promise is not in requests(). */
  async function shopWithPromise(t) {
    const seller = await startKeyServer();
    t.after(() => seller.stop());
    const now = Date.now();
    const statement = {
      v: 1, kind: "offer", ref: newRef(), shop: seller.origin, item: { id: "sx-200", title: "Sonar" }, price: { amount_minor: 18900, currency: "EUR" },
      city: "Lviv", delivery_date: new Date(now + 86_400_000).toISOString().slice(0, 10), issued_at: new Date(now - 60_000).toISOString(),
      expires_at: new Date(now + 1_740_000).toISOString(), alternative: null,
    };
    const recorded = await post(`${worker.origin}/ledger/promises`, { envelope: await signStatement(statement, seller.jwk, "k1") }, newVisitor());
    assert.equal(recorded.status, 201, await recorded.clone().text());
    const start = seller.requests();
    const deliver = (report, visitor) => post(`${worker.origin}/ledger/deliveries`, { report }, visitor);
    return {
      seller,
      requests: () => seller.requests() - start,
      sendFalse: (visitor, kid = "k1") => deliver({ ...unsigned(seller.origin, { ref: statement.ref }), kid }, visitor),
      sendSigned: async (visitor, key = seller.jwk, kid = "k1") => {
        const at = new Date().toISOString();
        return deliver(await signDelivery({ v: 1, kind: "delivery_report", ref: statement.ref, shop: seller.origin, delivered_on: at.slice(0, 10), source: "shop", reported_at: at }, key, kid), visitor);
      },
      // Move the last key request one minute into the past.
      minuteLater: () => worker.query(`UPDATE shop_keys SET requested_at = requested_at - 60000 WHERE shop = '${seller.origin}'`),
    };
  }
  async function expectWait(response, max) {
    assert.equal(response.status, 429, await response.clone().text());
    assert.deepEqual(await response.json(), { error: "too_many_requests" });
    const seconds = Number(response.headers.get("retry-after"));
    assert.ok(seconds >= 1 && seconds <= max, `Retry-After: ${seconds}`);
  }

  test("many false delivery reports cause one key request, and the signed report from the same address passes", async (t) => {
    const { requests, sendFalse, sendSigned } = await shopWithPromise(t);
    const visitor = newVisitor();
    for (let n = 0; n < 5; n += 1) {
      const response = await sendFalse(visitor);
      assert.equal(response.status, 422, await response.clone().text());
      assert.deepEqual(await response.json(), { error: "bad_signature" });
    }
    const signed = await sendSigned(visitor);
    assert.equal(signed.status, 201, await signed.clone().text());
    assert.equal(requests(), 1);
  });

  test("false reports with other key ids cause no more key requests, and the signed report still passes", async (t) => {
    const { requests, sendFalse, sendSigned } = await shopWithPromise(t);
    const visitor = newVisitor();
    assert.equal((await sendFalse(visitor, "x0")).status, 422);
    for (const kid of ["x1", "x2", "x3"]) await expectWait(await sendFalse(visitor, kid), 60);
    assert.equal((await sendSigned(visitor)).status, 201);
    assert.equal(requests(), 1);
  });

  test("a report with a new key gets 429 until the next key request, and an old key stops then", async (t) => {
    const { seller, requests, sendFalse, sendSigned, minuteLater } = await shopWithPromise(t);
    const visitor = newVisitor();
    assert.equal((await sendFalse(visitor)).status, 422);
    const next = await newSigningJwk();
    seller.keys = { k2: next };
    await expectWait(await sendSigned(visitor, next, "k2"), 60);
    await minuteLater();
    const old = await sendSigned(visitor);
    assert.equal(old.status, 422, await old.clone().text());
    assert.equal((await sendSigned(visitor, next, "k2")).status, 201);
    assert.equal(requests(), 2);
  });

  test("after a failed key request the next one waits for a minute", async (t) => {
    const { seller, requests, sendSigned, minuteLater } = await shopWithPromise(t);
    const visitor = newVisitor();
    seller.status = 503;
    const failed = await sendSigned(visitor);
    assert.equal(failed.status, 422);
    assert.deepEqual(await failed.json(), { error: "key_unavailable" });
    seller.status = 200;
    await expectWait(await sendSigned(visitor), 60);
    assert.equal(requests(), 1);
    await minuteLater();
    assert.equal((await sendSigned(visitor)).status, 201);
  });

  test("during a key request the old key does not pass, and the wait is short", async (t) => {
    const { seller, requests, sendFalse, sendSigned, minuteLater } = await shopWithPromise(t);
    const visitor = newVisitor();
    assert.equal((await sendFalse(visitor)).status, 422);
    await minuteLater();
    let open;
    seller.gate = new Promise((resolve) => (open = resolve));
    const waiting = sendFalse(visitor);
    const end = Date.now() + 10_000;
    while (requests() < 2 && Date.now() < end) await new Promise((resolve) => setImmediate(resolve));
    await expectWait(await sendSigned(visitor), 6);
    open();
    assert.equal((await waiting).status, 422);
    assert.equal((await sendSigned(visitor)).status, 201);
    assert.equal(requests(), 2);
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
