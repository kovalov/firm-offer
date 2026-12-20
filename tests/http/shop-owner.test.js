// HTTP tests of "Shop owner (demo)": POST /api/demo/stock of Volta Audio (shop-server/handlers.js)
// and POST /ledger/stock-changes of the ledger Worker.
//
// Two Volta servers run: one on the test clock without a ledger, for the stock and the limits,
// and one on the real clock with the ledger Worker as its service LEDGER.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { envelopeSha256, verifyChain } from "../../shared/ledger-chain.js";
import { signStockChange, verifyStockChange } from "../../shared/offer.js";
import { startShop } from "./harness.mjs";
import { freePort, startWorker } from "./helpers/wrangler-dev.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

let visitors = 0;
function newVisitor() {
  visitors += 1;
  return `198.51.100.${visitors}`;
}

function setStock(shop, body, { visitor = newVisitor(), time, headers = {} } = {}) {
  return fetch(`${shop.origin}/api/demo/stock`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": visitor,
      ...(time === undefined ? {} : { "x-test-now": new Date(time).toISOString() }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Shop owner (demo): the stock of the demo item", () => {
  let shop;
  // Each test runs on its own later day, so the holds and the limits of one test do not change another.
  let day = 10;
  // It starts at 01:00 UTC: the limit of a visitor is for one UTC day.
  const testDay = () => Math.floor(Date.now() / DAY_MS + (day += 1)) * DAY_MS + 60 * MINUTE_MS;

  before(async () => {
    shop = await startShop("volta", { inspectorPort: await freePort(), port: await freePort(), testClock: true });
  });
  after(async () => shop?.stop());

  const at = (time) => ({ "content-type": "application/json", "x-test-now": new Date(time).toISOString() });
  async function stockOf(id, time) {
    const { items } = await (await fetch(`${shop.origin}/api/items`, { headers: at(time) })).json();
    return items.find((item) => item.id === id).stock;
  }
  async function offer(time) {
    const response = await fetch(`${shop.origin}/api/offers`, { method: "POST", headers: at(time), body: JSON.stringify({ item_id: "echo-mini", city: "Kyiv" }) });
    assert.equal(response.status, 201);
    return response.json();
  }
  const reserve = (ref, time) => fetch(`${shop.origin}/api/reservations`, { method: "POST", headers: at(time), body: JSON.stringify({ ref }) });

  test("sets the available stock to 5, 1 and 0, and the shop signs each change", async () => {
    const time = testDay();
    const keys = await (await fetch(`${shop.origin}/.well-known/firm-offer-key.json`)).json();
    for (const [index, stock] of [5, 1, 0].entries()) {
      const now = time + index * 1000;
      const response = await setStock(shop, { item_id: "echo-mini", stock }, { time: now });
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      assert.deepEqual({ item_id: body.item_id, stock: body.stock, source: body.source }, { item_id: "echo-mini", stock, source: "demo-owner" });
      assert.deepEqual((await verifyStockChange(body.change, { keys, expectedShop: shop.origin })).statement, {
        v: 1, kind: "demo_stock_change", shop: shop.origin, item_id: "echo-mini", stock, source: "demo-owner", changed_at: new Date(now).toISOString(),
      });
      // This server has no ledger. The change still works, and the answer says so.
      assert.deepEqual(body.ledger, { recorded: false, error: "ledger_unavailable" });
      assert.equal(await stockOf("echo-mini", now), stock);
      assert.equal((await offer(now)).kind, stock > 0 ? "offer" : "out_of_stock");
    }
  });

  test("changes only the demo item", async () => {
    const time = testDay();
    const before = await stockOf("sx-200", time);
    for (const item_id of ["sx-200", "no-such-item", "ECHO-MINI"]) {
      const response = await setStock(shop, { item_id, stock: 0 }, { time });
      assert.equal(response.status, 403, item_id);
      assert.deepEqual(await response.json(), { error: "not_a_demo_item" });
    }
    assert.equal(await stockOf("sx-200", time), before);
  });

  test("takes only 0, 1 or 5 and only the two fields", async () => {
    const time = testDay();
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time });
    const bad = [
      { item_id: "echo-mini", stock: 2 }, { item_id: "echo-mini", stock: -1 }, { item_id: "echo-mini", stock: 1.5 },
      { item_id: "echo-mini", stock: "5" }, { item_id: "echo-mini", stock: null }, { item_id: "echo-mini" }, { item_id: 7, stock: 1 },
      { item_id: "echo-mini", stock: 5, price_minor: 1 }, [], "not json",
    ];
    for (const body of bad) {
      const response = await setStock(shop, body, { time });
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual(await response.json(), { error: "bad_request" });
    }
    assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time, headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await fetch(`${shop.origin}/api/demo/stock`)).status, 405);
    assert.equal(await stockOf("echo-mini", time), 1);
  });

  test("a stock change leaves each reservation as it is, and the new number stays the number", async () => {
    const time = testDay();
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time });
    const first = await offer(time);
    const second = await offer(time);
    const third = await offer(time);
    assert.equal((await reserve(first.ref, time)).status, 201);
    assert.equal(await stockOf("echo-mini", time), 0);

    // "1" makes one unit available. The unit of the first buyer is not a part of it.
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time: time + MINUTE_MS });
    assert.equal(await stockOf("echo-mini", time + MINUTE_MS), 1);
    assert.equal((await reserve(second.ref, time + MINUTE_MS)).status, 201);
    const refused = await reserve(third.ref, time + MINUTE_MS);
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).reason, "out_of_stock");
    assert.equal((await (await reserve(first.ref, time + MINUTE_MS)).json()).reason, "duplicate");

    // A hold from before the change gives no unit back. A hold from after it does, after 15 minutes.
    assert.equal(await stockOf("echo-mini", time + 14 * MINUTE_MS), 0);
    assert.equal(await stockOf("echo-mini", time + 15 * MINUTE_MS + 1000), 0);
    assert.equal(await stockOf("echo-mini", time + 16 * MINUTE_MS + 1000), 1);
  });

  test("a hold that ends during the last-unit scenario adds no second unit", async () => {
    const time = testDay();
    // The first run of the scenario takes the last unit at minute 2.
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time });
    assert.equal((await reserve((await offer(time)).ref, time + 2 * MINUTE_MS)).status, 201);

    // The second run starts at minute 15. The hold of the first run ends at minute 17.
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time: time + 15 * MINUTE_MS });
    const first = await offer(time + 16 * MINUTE_MS);
    const second = await offer(time + 16 * MINUTE_MS);
    assert.equal((await reserve(first.ref, time + 17.5 * MINUTE_MS)).status, 201);
    const refused = await reserve(second.ref, time + 18 * MINUTE_MS);
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).reason, "out_of_stock");

    // "0" stays 0 after all holds end.
    await setStock(shop, { item_id: "echo-mini", stock: 0 }, { time: time + 19 * MINUTE_MS });
    assert.equal(await stockOf("echo-mini", time + 60 * MINUTE_MS), 0);
  });

  test("a stock change of the demo item does not end the hold of another item", async () => {
    const time = testDay();
    const before = await stockOf("sx-200", time);
    const response = await fetch(`${shop.origin}/api/offers`, { method: "POST", headers: at(time), body: JSON.stringify({ item_id: "sx-200", city: "Kyiv" }) });
    assert.equal((await reserve((await response.json()).ref, time)).status, 201);
    await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time: time + 1000 });
    assert.equal(await stockOf("sx-200", time + 2000), before - 1);
  });

  test("stock 0 after an offer makes the shop sign a refusal", async () => {
    const time = testDay();
    await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time });
    const { ref } = await offer(time);
    await setStock(shop, { item_id: "echo-mini", stock: 0 }, { time: time + 1000 });
    const body = await (await reserve(ref, time + 2000)).json();
    assert.equal(body.reason, "out_of_stock");
    assert.equal(body.answer.statement.kind, "reservation_refused");
  });

  test("one visitor gets 5 changes a minute, and all visitors together 20", async () => {
    const time = testDay();
    const visitor = newVisitor();
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time: time + index, visitor })).status, 200);
    }
    const limited = await setStock(shop, { item_id: "echo-mini", stock: 0 }, { time: time + 10, visitor });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.deepEqual(await limited.json(), { error: "too_many_changes" });
    assert.equal(await stockOf("echo-mini", time + 10), 5);

    for (let index = 0; index < 15; index += 1) {
      assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time: time + 20 + index })).status, 200);
    }
    assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 0 }, { time: time + 50 })).status, 429);
    // A refused change does not count. One minute later the visitor can change the stock again.
    assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 1 }, { time: time + MINUTE_MS + 100, visitor })).status, 200);
  });

  test("changes at the same time do not pass the limit", async () => {
    const time = testDay();
    const visitor = newVisitor();
    const answers = await Promise.all(Array.from({ length: 8 }, () => setStock(shop, { item_id: "echo-mini", stock: 5 }, { time, visitor })));
    assert.deepEqual(answers.map((response) => response.status).sort(), [200, 200, 200, 200, 200, 429, 429, 429]);
  });

  test("one visitor gets 40 changes a day", async () => {
    const time = testDay();
    const visitor = newVisitor();
    for (let index = 0; index < 40; index += 1) {
      assert.equal((await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time: time + index * MINUTE_MS, visitor })).status, 200, String(index));
    }
    const limited = await setStock(shop, { item_id: "echo-mini", stock: 5 }, { time: time + 41 * MINUTE_MS, visitor });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "86400");
  });
});

describe("Shop owner (demo): the public ledger", () => {
  let shop;
  let worker;

  before(async () => {
    const name = `ledger-${randomUUID().slice(0, 8)}`;
    const port = await freePort();
    worker = await startWorker(
      {
        COMPARE_ORIGINS: "http://localhost:8788",
        ALLOW_LOCAL_HTTP_SHOPS: "true",
        LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
        DEMO_ITEMS: `http://127.0.0.1:${port}#echo-mini`,
      },
      { name },
    );
    shop = await startShop("volta", { inspectorPort: await freePort(), port, ledger: name });
  });
  after(async () => {
    await shop?.stop();
    await worker?.stop();
  });

  const entries = async () => (await (await fetch(`${worker.origin}/ledger/entries`)).json()).entries;
  const counts = async () => {
    const { count, kept, broken, overdue, demo } = await (await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(shop.origin)}`)).json();
    return { count, kept, broken, overdue, demo };
  };
  const postChange = (change) =>
    fetch(`${worker.origin}/ledger/stock-changes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ change }) });

  test("each change becomes a demo-owner entry of the chain and changes no count", async () => {
    const before = await counts();
    const response = await setStock(shop, { item_id: "echo-mini", stock: 1 });
    const body = await response.json();
    assert.deepEqual(body.ledger, { recorded: true, seq: 1 });
    const all = await entries();
    assert.equal(all.length, 1);
    const { recorded_at: recordedAt, ...entry } = all[0].body;
    assert.ok(Date.parse(recordedAt));
    assert.deepEqual(entry, {
      type: "demo_stock_change", seq: 1, shop: shop.origin, item_id: "echo-mini", stock: 1, source: "demo-owner",
      changed_at: body.change.statement.changed_at, evidence_sha256: await envelopeSha256(body.change),
    });
    assert.equal((await verifyChain(all)).ok, true);
    assert.deepEqual(await counts(), before);

    // The same signed change again adds nothing.
    const again = await postChange(body.change);
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { seq: 1, duplicate: true });
    assert.equal((await entries()).length, 1);
  });

  test("the ledger refuses a change without the shop's signature", async () => {
    const { change } = await (await setStock(shop, { item_id: "echo-mini", stock: 5 })).json();
    const size = (await entries()).length;
    const forged = await postChange({ ...change, statement: { ...change.statement, stock: 0 } });
    assert.equal(forged.status, 422);
    assert.deepEqual(await forged.json(), { error: "bad_signature" });
    const stranger = await signStockChange({ ...change.statement, stock: 0 }, await newSigningJwk(), "k1");
    assert.deepEqual(await (await postChange(stranger)).json(), { error: "bad_signature" });
    assert.equal((await entries()).length, size);
  });
});

describe("POST /ledger/stock-changes with a pinned key", () => {
  const SHOP = "https://shop.example";
  let worker;
  let jwk;

  before(async () => {
    jwk = await newSigningJwk();
    const { d, ...publicJwk } = jwk;
    worker = await startWorker({
      COMPARE_ORIGINS: "http://localhost:8788",
      LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
      DEMO_ITEMS: `${SHOP}#echo-mini`,
      SHOP_KEYS: JSON.stringify({ [SHOP]: { keys: [{ kid: "k1", ...publicJwk }] } }),
    });
  });
  after(async () => worker?.stop());

  const post = async (statement) =>
    fetch(`${worker.origin}/ledger/stock-changes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ change: await signStockChange(statement, jwk, "k1") }),
    });
  const change = (changes = {}) => ({ v: 1, kind: "demo_stock_change", shop: SHOP, item_id: "echo-mini", stock: 1, source: "demo-owner", changed_at: new Date().toISOString(), ...changes });

  test("takes a demo item only, and only a change of the last 5 minutes", async () => {
    assert.equal((await post(change())).status, 201);
    const other = await post(change({ item_id: "sx-200" }));
    assert.equal(other.status, 422);
    assert.deepEqual(await other.json(), { error: "not_a_demo_item" });
    for (const offset of [-6, 6]) {
      const response = await post(change({ changed_at: new Date(Date.now() + offset * MINUTE_MS).toISOString() }));
      assert.equal(response.status, 422, String(offset));
      assert.deepEqual(await response.json(), { error: "bad_change_time" });
    }
  });

  test("changes at the same time all get their own entry", async () => {
    const before = (await (await fetch(`${worker.origin}/ledger/entries`)).json()).entries.length;
    const now = Date.now();
    const answers = await Promise.all([1, 2, 3].map((index) => change({ changed_at: new Date(now - index).toISOString() })).map(post));
    assert.deepEqual(answers.map((response) => response.status), [201, 201, 201]);
    const { entries } = await (await fetch(`${worker.origin}/ledger/entries`)).json();
    assert.equal(entries.length, before + 3);
    assert.equal((await verifyChain(entries)).ok, true);
  });
});
