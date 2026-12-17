// HTTP tests of the Volta Audio shop server (Pages Functions and D1).
// The tests start "wrangler pages dev" on the shop's local origin (see harness.mjs).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { verifyEnvelope } from "../../shared/offer.js";
import { newRef, REF_PATTERN } from "../../shared/ref.js";
import { startShop } from "./harness.mjs";

const COMPARE_ORIGIN = "http://localhost:8788";
const MINUTE_MS = 60_000;

let shop;

before(async () => {
  shop = await startShop("volta", { inspectorPort: 9341 });
});

after(async () => {
  await shop?.stop();
});

function item(id) {
  const found = shop.catalog.find((entry) => entry.id === id);
  assert.ok(found, `the catalog has ${id}`);
  return found;
}

async function postOffer(body, headers = {}) {
  return fetch(`${shop.origin}/api/offers`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function createOffer(itemId, city) {
  const response = await postOffer({ item_id: itemId, city });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

async function getEnvelope(ref) {
  const response = await fetch(`${shop.origin}/api/offers/${ref}`);
  assert.equal(response.status, 200);
  return response.json();
}

async function getKeys() {
  return (await fetch(`${shop.origin}/.well-known/firm-offer-key.json`)).json();
}

async function stockOf(id) {
  const response = await fetch(`${shop.origin}/api/items?q=${encodeURIComponent(item(id).title)}`);
  assert.equal(response.status, 200);
  const { items } = await response.json();
  const found = items.find((entry) => entry.id === id);
  assert.ok(found, `GET /api/items returns ${id}`);
  return found.stock;
}

function addDays(isoTime, days) {
  const date = new Date(`${isoTime.slice(0, 10)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test("GET /.well-known/firm-offer-key.json returns one Ed25519 JWK with CORS *", async () => {
  const response = await fetch(`${shop.origin}/.well-known/firm-offer-key.json`, { headers: { origin: COMPARE_ORIGIN } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.json();
  assert.equal(body.keys.length, 1);
  const [key] = body.keys;
  assert.equal(key.kid, "k1");
  assert.equal(key.kty, "OKP");
  assert.equal(key.crv, "Ed25519");
  assert.match(key.x, /^[A-Za-z0-9_-]{43}$/);
  assert.equal("d" in key, false, "the public key file has no private part");
  assert.deepEqual(Object.keys(key).sort(), ["crv", "kid", "kty", "x"]);
});

test("POST /api/offers for an item in stock returns 201 with a ref matching REF_PATTERN", async () => {
  const response = await postOffer({ item_id: "sx-200", city: "Kyiv" });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.ref, REF_PATTERN);
  assert.equal(body.kind, "offer");
  assert.deepEqual(Object.keys(body).sort(), ["kind", "ref"]);
});

test("GET /api/offers/:ref returns an envelope that verifyEnvelope accepts with expectedShop=http://127.0.0.1:8791", async () => {
  const { ref } = await createOffer("sx-200", "Kyiv");
  const envelope = await getEnvelope(ref);
  const result = await verifyEnvelope(envelope, { expectedShop: "http://127.0.0.1:8791", keys: await getKeys(), now: new Date() });
  assert.equal(result.state, "confirmed", JSON.stringify(result));
  assert.equal(result.statement.ref, ref);
  assert.deepEqual(result.statement.item, { id: "sx-200", title: item("sx-200").title });
  assert.deepEqual(result.statement.price, { amount_minor: item("sx-200").price_minor, currency: "EUR" });
  assert.equal(result.statement.city, "Kyiv");
  assert.equal(result.statement.alternative, null);
  assert.equal(envelope.kid, "k1");
});

test("delivery_date equals today plus delivery_days[city]", async () => {
  for (const city of ["Kyiv", "Warsaw", "Berlin"]) {
    const { ref } = await createOffer("ember-anc-700", city);
    const { statement } = await getEnvelope(ref);
    // "Today" is the UTC date of issued_at, so the test does not depend on the time of the run.
    assert.equal(statement.delivery_date, addDays(statement.issued_at, item("ember-anc-700").delivery_days[city]), city);
  }
});

test("expires_at - issued_at equals 30 minutes", async () => {
  const before = Date.now();
  const { ref } = await createOffer("halo-h3", "Lviv");
  const { statement } = await getEnvelope(ref);
  const issued = Date.parse(statement.issued_at);
  assert.equal(Date.parse(statement.expires_at) - issued, 30 * MINUTE_MS);
  assert.ok(Math.abs(issued - before) < MINUTE_MS, "issued_at is the time of the request");
});

test("POST /api/offers does not change stock", async () => {
  const stockBefore = await stockOf("halo-h3");
  assert.ok(stockBefore > 0);
  for (let i = 0; i < 5; i += 1) await createOffer("halo-h3", "Odesa");
  assert.equal(await stockOf("halo-h3"), stockBefore);
});

test("POST /api/offers for an item with stock 0 returns kind out_of_stock with an alternative when one exists", async () => {
  assert.equal(item("drift-buds-2").stock, 0);
  const { ref, kind } = await createOffer("drift-buds-2", "Kyiv");
  assert.equal(kind, "out_of_stock");
  const result = await verifyEnvelope(await getEnvelope(ref), { expectedShop: shop.origin, keys: await getKeys(), now: new Date() });
  assert.equal(result.state, "out_of_stock", JSON.stringify(result));
  assert.equal(result.statement.price, null);
  assert.equal(result.statement.delivery_date, null);
  assert.deepEqual(result.statement.alternative, { id: "kite-open-ear", title: item("kite-open-ear").title });
});

test("POST /api/offers for an item with stock 0 and no alternative returns out_of_stock with alternative null", async () => {
  assert.equal(item("pulse-mini").stock, 0);
  assert.equal(item("pulse-mini").alternative_id, null);
  const { ref, kind } = await createOffer("pulse-mini", "Berlin");
  assert.equal(kind, "out_of_stock");
  const { statement } = await getEnvelope(ref);
  assert.equal(statement.alternative, null);
});

test("POST /api/offers for an item with stock 0 whose alternative is also out of stock returns alternative null", async () => {
  assert.equal(item("pulse-max").stock, 0);
  assert.equal(item(item("pulse-max").alternative_id).stock, 0);
  const { ref, kind } = await createOffer("pulse-max", "Berlin");
  assert.equal(kind, "out_of_stock");
  const { statement } = await getEnvelope(ref);
  assert.equal(statement.alternative, null);
});

test("POST /api/offers with an unknown item or city returns 400", async () => {
  const bad = [
    { item_id: "no-such-item", city: "Kyiv" },
    { item_id: "sx-200", city: "Paris" },
    { item_id: "sx-200", city: "kyiv " },
    // The stage 1 conformance check calls actions with these values.
    { item_id: "Stage 1 check", city: "Stage 1 check" },
    { item_id: "sx-200" },
    { city: "Kyiv" },
    { item_id: 5, city: "Kyiv" },
    { item_id: "sx-200", city: "Kyiv", extra: true },
    [],
    "not json",
  ];
  for (const body of bad) {
    const response = await postOffer(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    const answer = await response.json();
    assert.equal(typeof answer.error, "string", JSON.stringify(body));
    assert.equal("ref" in answer, false);
  }
});

test("GET /api/offers/UNKNOWN1 returns 404", async () => {
  const response = await fetch(`${shop.origin}/api/offers/UNKNOWN1`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { found: false });
});

test("GET /api/offers/:ref for a well-formed ref that no offer has returns 404", async () => {
  const response = await fetch(`${shop.origin}/api/offers/${newRef()}`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { found: false });
});

test("GET /api/items returns the catalog with price_eur and live stock", async () => {
  const response = await fetch(`${shop.origin}/api/items`);
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert.deepEqual(items.map((entry) => entry.id).sort(), shop.catalog.map((entry) => entry.id).sort());
  for (const entry of items) {
    assert.deepEqual(Object.keys(entry).sort(), ["id", "price_eur", "stock", "title"]);
    assert.equal(entry.price_eur, item(entry.id).price_minor / 100);
  }
});

test("GET /api/items?q= finds an item by its title or id, in any case", async () => {
  for (const q of ["sonar sx-200", "SX200", "sx-200", "Sonar headphones"]) {
    const { items } = await (await fetch(`${shop.origin}/api/items?q=${encodeURIComponent(q)}`)).json();
    assert.equal(items[0]?.id, "sx-200", q);
  }
  const { items } = await (await fetch(`${shop.origin}/api/items?q=${encodeURIComponent("Stage 1 check")}`)).json();
  assert.deepEqual(items, []);
});

test("business endpoints send no Access-Control-Allow-Origin header", async () => {
  const headers = { origin: COMPARE_ORIGIN };
  const { ref } = await createOffer("sx-200", "Kyiv");
  const responses = [
    await fetch(`${shop.origin}/api/items?q=sonar`, { headers }),
    await postOffer({ item_id: "sx-200", city: "Kyiv" }, headers),
    await fetch(`${shop.origin}/api/offers/${ref}`, { headers }),
    await fetch(`${shop.origin}/api/offers/${newRef()}`, { headers }),
    await postOffer("not json", headers),
    await fetch(`${shop.origin}/api/offers`, {
      method: "OPTIONS",
      headers: { ...headers, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    }),
  ];
  for (const response of responses) {
    assert.equal(response.headers.get("access-control-allow-origin"), null, `${response.url} ${response.status}`);
  }
});

test("POST /api/offers without a JSON content type returns 415 and no ref", async () => {
  for (const type of ["text/plain", "application/x-www-form-urlencoded", null]) {
    const response = await fetch(`${shop.origin}/api/offers`, {
      method: "POST",
      headers: type ? { "content-type": type } : {},
      body: JSON.stringify({ item_id: "sx-200", city: "Kyiv" }),
    });
    assert.equal(response.status, 415, String(type));
    assert.equal("ref" in (await response.json()), false);
  }
});

test("POST /api/offers with a body over 4096 bytes returns 413", async () => {
  const response = await postOffer({ item_id: "sx-200", city: "Kyiv", pad: "x".repeat(5000) });
  assert.equal(response.status, 413);
  assert.equal(typeof (await response.json()).error, "string");
});

test("GET /api/offers/:ref returns 404 for a lowercase ref and for bad percent-encoding", async () => {
  const { ref } = await createOffer("sx-200", "Kyiv");
  for (const path of [ref.toLowerCase(), "%E0%A4%A", "%"]) {
    const response = await fetch(`${shop.origin}/api/offers/${path}`);
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { found: false });
  }
});

test("unknown methods and paths under /api return 405 or 404", async () => {
  const { ref } = await createOffer("sx-200", "Kyiv");
  for (const method of ["POST", "PUT", "DELETE"]) {
    assert.equal((await fetch(`${shop.origin}/api/offers/${ref}`, { method })).status, 405, method);
  }
  assert.equal((await fetch(`${shop.origin}/api/offers`)).status, 405);
  assert.equal((await fetch(`${shop.origin}/api/items`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${shop.origin}/api/nothing`)).status, 404);
});
