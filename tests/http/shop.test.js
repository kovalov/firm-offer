// HTTP tests of the signing shop servers (Pages Functions and D1): Volta Audio and
// Northbeam Electronics. Both shops run the same server code (shop-server/handlers.js)
// with their own catalog, key and origin. Each test runs for both shops.
// The tests start "wrangler pages dev" on each shop's local origin (see harness.mjs).
//
// The tests find catalog items by their role, not by a fixed id, because the shops have
// different catalogs. Each shop's catalog must have an item for each role (see SHOPS).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { verifyAnswer, verifyEnvelope } from "../../shared/offer.js";
import { newRef, REF_PATTERN } from "../../shared/ref.js";
import { startShop } from "./harness.mjs";

const COMPARE_ORIGIN = "http://localhost:8788";
const MINUTE_MS = 60_000;

// The roles of catalog items in the tests:
// - inStock, inStockOther: items with stock > 0 and no alternative.
// - smallStock: an item with stock > 0. A test reserves all of its stock.
// - outWithAlternative: stock 0, its alternative has stock > 0.
// - outNoAlternative: stock 0, alternative_id null.
// - outDeadAlternative: stock 0, its alternative also has stock 0.
// - search: an item and words that GET /api/items?q= must find it by.
// - origin: the local origin of the shop in the contract. The shop signs with it.
// - plainPort, inspectorPorts: ports for the second server without the test clock and
//   for the wrangler inspectors.
const SHOPS = [
  {
    site: "volta",
    name: "Volta Audio",
    origin: "http://127.0.0.1:8791",
    inspectorPorts: [9341, 9342],
    plainPort: 8790,
    roles: {
      inStock: "sx-200",
      inStockOther: "halo-h3",
      smallStock: "ember-anc-700",
      outWithAlternative: "drift-buds-2",
      outNoAlternative: "pulse-mini",
      outDeadAlternative: "pulse-max",
      search: { id: "sx-200", queries: ["sonar sx-200", "SX200", "sx-200", "Sonar headphones"] },
    },
  },
  {
    site: "northbeam",
    name: "Northbeam Electronics",
    origin: "http://127.0.0.1:8792",
    inspectorPorts: [9343, 9344],
    plainPort: 8786,
    roles: {
      inStock: "halo-h3",
      inStockOther: "pulse-mini",
      smallStock: "ember-anc-700",
      outWithAlternative: "sx-200",
      outNoAlternative: "kite-open-ear",
      outDeadAlternative: "drift-buds-2",
      search: { id: "nova-pro", queries: ["nova pro", "NOVA-PRO", "novapro", "Nova headphones"] },
    },
  },
];

const running = new Map();

before(async () => {
  // With the test clock, a request with the x-test-now header runs at that time. Requests
  // without the header run at the real time.
  for (const config of SHOPS) {
    running.set(config.site, await startShop(config.site, { inspectorPort: config.inspectorPorts[0], testClock: true }));
  }
});

after(async () => {
  for (const shop of running.values()) await shop.stop();
});

function addDays(isoTime, days) {
  const date = new Date(`${isoTime.slice(0, 10)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function clockAt(time) {
  return { "x-test-now": new Date(time).toISOString() };
}

// Reservations (Task 7). Each test runs at its own time on the test clock, some days
// after the real time. So the holds of one test do not change the stock of another test.
// Each test must use a later time than every earlier test: a hold counts in every hold
// window that starts before it. The counter is shared by both shops.
let nextDay = 10;

/**
 * Return a time for one test: a new day, at least 10 days after the real time.
 */
function testDay() {
  nextDay += 1;
  return Date.now() + nextDay * 24 * 60 * MINUTE_MS;
}

/**
 * The client functions for one running shop.
 */
function client(shop) {
  const item = (id) => {
    const found = shop().catalog.find((entry) => entry.id === id);
    assert.ok(found, `the catalog has ${id}`);
    return found;
  };
  const postOffer = (body, headers = {}) =>
    fetch(`${shop().origin}/api/offers`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const createOffer = async (itemId, city) => {
    const response = await postOffer({ item_id: itemId, city });
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const getEnvelope = async (ref) => {
    const response = await fetch(`${shop().origin}/api/offers/${ref}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const getKeys = async () => (await fetch(`${shop().origin}/.well-known/firm-offer-key.json`)).json();
  const stockOf = async (id) => {
    const response = await fetch(`${shop().origin}/api/items?q=${encodeURIComponent(item(id).title)}`);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    const found = items.find((entry) => entry.id === id);
    assert.ok(found, `GET /api/items returns ${id}`);
    return found.stock;
  };
  const postReservation = (body, headers = {}) =>
    fetch(`${shop().origin}/api/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const offerAt = async (time, itemId, city = "Kyiv") => {
    const response = await postOffer({ item_id: itemId, city }, clockAt(time));
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const reserveAt = (time, ref) => postReservation({ ref }, clockAt(time));
  const stockAt = async (time, id) => {
    const response = await fetch(`${shop().origin}/api/items`, { headers: clockAt(time) });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    const found = items.find((entry) => entry.id === id);
    assert.ok(found, `GET /api/items returns ${id}`);
    return found.stock;
  };
  return { item, postOffer, createOffer, getEnvelope, getKeys, stockOf, postReservation, offerAt, reserveAt, stockAt };
}

async function expect409(response, reason) {
  assert.equal(response.status, 409, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["answer", "reason"]);
  assert.equal(body.reason, reason);
  // Each refusal carries the shop's signed answer with the same reason.
  assert.equal(body.answer.statement.kind, "reservation_refused");
  assert.equal(body.answer.statement.reason, reason);
}

function defineShopTests(config) {
  const { roles } = config;
  const shop = () => running.get(config.site);
  const { item, postOffer, createOffer, getEnvelope, getKeys, stockOf, postReservation, offerAt, reserveAt, stockAt } = client(shop);

  test("the catalog has an item for each role of the tests", () => {
    const stock = (id) => item(id).stock;
    for (const id of [roles.inStock, roles.inStockOther, roles.smallStock]) assert.ok(stock(id) > 0, id);
    assert.equal(item(roles.inStock).alternative_id, null);
    assert.equal(item(roles.inStockOther).alternative_id, null);
    assert.equal(stock(roles.outWithAlternative), 0);
    assert.ok(stock(item(roles.outWithAlternative).alternative_id) > 0);
    assert.equal(stock(roles.outNoAlternative), 0);
    assert.equal(item(roles.outNoAlternative).alternative_id, null);
    assert.equal(stock(roles.outDeadAlternative), 0);
    assert.equal(stock(item(roles.outDeadAlternative).alternative_id), 0);
  });

  test("GET /.well-known/firm-offer-key.json returns one Ed25519 JWK with CORS *", async () => {
    const response = await fetch(`${shop().origin}/.well-known/firm-offer-key.json`, { headers: { origin: COMPARE_ORIGIN } });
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
    const response = await postOffer({ item_id: roles.inStock, city: "Kyiv" });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.match(body.ref, REF_PATTERN);
    assert.equal(body.kind, "offer");
    assert.deepEqual(Object.keys(body).sort(), ["kind", "ref"]);
  });

  test(`GET /api/offers/:ref returns an envelope that verifyEnvelope accepts with expectedShop=${config.origin}`, async () => {
    assert.equal(shop().origin, config.origin);
    const { ref } = await createOffer(roles.inStock, "Kyiv");
    const envelope = await getEnvelope(ref);
    const result = await verifyEnvelope(envelope, { expectedShop: config.origin, keys: await getKeys(), now: new Date() });
    assert.equal(result.state, "confirmed", JSON.stringify(result));
    assert.equal(result.statement.shop, config.origin);
    assert.equal(result.statement.ref, ref);
    assert.deepEqual(result.statement.item, { id: roles.inStock, title: item(roles.inStock).title });
    assert.deepEqual(result.statement.price, { amount_minor: item(roles.inStock).price_minor, currency: "EUR" });
    assert.equal(result.statement.city, "Kyiv");
    assert.equal(result.statement.alternative, null);
    assert.equal(envelope.kid, "k1");
  });

  test("delivery_date equals today plus delivery_days[city]", async () => {
    for (const city of ["Kyiv", "Warsaw", "Berlin"]) {
      const { ref } = await createOffer(roles.smallStock, city);
      const { statement } = await getEnvelope(ref);
      // "Today" is the UTC date of issued_at, so the test does not depend on the time of the run.
      assert.equal(statement.delivery_date, addDays(statement.issued_at, item(roles.smallStock).delivery_days[city]), city);
    }
  });

  test("expires_at - issued_at equals 30 minutes", async () => {
    const before = Date.now();
    const { ref } = await createOffer(roles.inStockOther, "Lviv");
    const { statement } = await getEnvelope(ref);
    const issued = Date.parse(statement.issued_at);
    assert.equal(Date.parse(statement.expires_at) - issued, 30 * MINUTE_MS);
    assert.ok(Math.abs(issued - before) < MINUTE_MS, "issued_at is the time of the request");
  });

  test("POST /api/offers does not change stock", async () => {
    const stockBefore = await stockOf(roles.inStockOther);
    assert.ok(stockBefore > 0);
    for (let i = 0; i < 5; i += 1) await createOffer(roles.inStockOther, "Odesa");
    assert.equal(await stockOf(roles.inStockOther), stockBefore);
  });

  test("POST /api/offers for an item with stock 0 returns kind out_of_stock with an alternative when one exists", async () => {
    const out = roles.outWithAlternative;
    const alternative = item(out).alternative_id;
    assert.equal(item(out).stock, 0);
    const { ref, kind } = await createOffer(out, "Kyiv");
    assert.equal(kind, "out_of_stock");
    const result = await verifyEnvelope(await getEnvelope(ref), { expectedShop: shop().origin, keys: await getKeys(), now: new Date() });
    assert.equal(result.state, "out_of_stock", JSON.stringify(result));
    assert.equal(result.statement.price, null);
    assert.equal(result.statement.delivery_date, null);
    assert.deepEqual(result.statement.alternative, { id: alternative, title: item(alternative).title });
  });

  test("POST /api/offers for an item with stock 0 and no alternative returns out_of_stock with alternative null", async () => {
    const out = roles.outNoAlternative;
    assert.equal(item(out).stock, 0);
    assert.equal(item(out).alternative_id, null);
    const { ref, kind } = await createOffer(out, "Berlin");
    assert.equal(kind, "out_of_stock");
    const { statement } = await getEnvelope(ref);
    assert.equal(statement.alternative, null);
  });

  test("POST /api/offers for an item with stock 0 whose alternative is also out of stock returns alternative null", async () => {
    const out = roles.outDeadAlternative;
    assert.equal(item(out).stock, 0);
    assert.equal(item(item(out).alternative_id).stock, 0);
    const { ref, kind } = await createOffer(out, "Berlin");
    assert.equal(kind, "out_of_stock");
    const { statement } = await getEnvelope(ref);
    assert.equal(statement.alternative, null);
  });

  test("POST /api/offers with an unknown item or city returns 400", async () => {
    const id = roles.inStock;
    const bad = [
      { item_id: "no-such-item", city: "Kyiv" },
      { item_id: id, city: "Paris" },
      { item_id: id, city: "kyiv " },
      // The stage 1 conformance check calls actions with these values.
      { item_id: "Stage 1 check", city: "Stage 1 check" },
      { item_id: id },
      { city: "Kyiv" },
      { item_id: 5, city: "Kyiv" },
      { item_id: id, city: "Kyiv", extra: true },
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
    const response = await fetch(`${shop().origin}/api/offers/UNKNOWN1`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { found: false });
  });

  test("GET /api/offers/:ref for a well-formed ref that no offer has returns 404", async () => {
    const response = await fetch(`${shop().origin}/api/offers/${newRef()}`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { found: false });
  });

  test("GET /api/items returns the catalog with price_eur and live stock", async () => {
    const response = await fetch(`${shop().origin}/api/items`);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.deepEqual(items.map((entry) => entry.id).sort(), shop().catalog.map((entry) => entry.id).sort());
    for (const entry of items) {
      assert.deepEqual(Object.keys(entry).sort(), ["id", "price_eur", "stock", "title"]);
      assert.equal(entry.price_eur, item(entry.id).price_minor / 100);
      assert.equal(entry.stock, item(entry.id).stock);
    }
  });

  test("GET /api/items?q= finds an item by its title or id, in any case", async () => {
    for (const q of roles.search.queries) {
      const { items } = await (await fetch(`${shop().origin}/api/items?q=${encodeURIComponent(q)}`)).json();
      assert.equal(items[0]?.id, roles.search.id, q);
    }
    const { items } = await (await fetch(`${shop().origin}/api/items?q=${encodeURIComponent("Stage 1 check")}`)).json();
    assert.deepEqual(items, []);
  });

  test("business endpoints send no Access-Control-Allow-Origin header", async () => {
    const headers = { origin: COMPARE_ORIGIN };
    const { ref } = await createOffer(roles.inStock, "Kyiv");
    const responses = [
      await fetch(`${shop().origin}/api/items?q=${encodeURIComponent(item(roles.inStock).title)}`, { headers }),
      await postOffer({ item_id: roles.inStock, city: "Kyiv" }, headers),
      await fetch(`${shop().origin}/api/offers/${ref}`, { headers }),
      await fetch(`${shop().origin}/api/offers/${newRef()}`, { headers }),
      await postOffer("not json", headers),
      await postReservation({ ref: newRef() }, headers),
      await fetch(`${shop().origin}/api/offers`, {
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
      const response = await fetch(`${shop().origin}/api/offers`, {
        method: "POST",
        headers: type ? { "content-type": type } : {},
        body: JSON.stringify({ item_id: roles.inStock, city: "Kyiv" }),
      });
      assert.equal(response.status, 415, String(type));
      assert.equal("ref" in (await response.json()), false);
    }
  });

  test("POST /api/offers with a body over 4096 bytes returns 413", async () => {
    const response = await postOffer({ item_id: roles.inStock, city: "Kyiv", pad: "x".repeat(5000) });
    assert.equal(response.status, 413);
    assert.equal(typeof (await response.json()).error, "string");
  });

  test("GET /api/offers/:ref returns 404 for a lowercase ref and for bad percent-encoding", async () => {
    const { ref } = await createOffer(roles.inStock, "Kyiv");
    for (const path of [ref.toLowerCase(), "%E0%A4%A", "%"]) {
      const response = await fetch(`${shop().origin}/api/offers/${path}`);
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), { found: false });
    }
  });

  test("unknown methods and paths under /api return 405 or 404", async () => {
    const { ref } = await createOffer(roles.inStock, "Kyiv");
    for (const method of ["POST", "PUT", "DELETE"]) {
      assert.equal((await fetch(`${shop().origin}/api/offers/${ref}`, { method })).status, 405, method);
    }
    assert.equal((await fetch(`${shop().origin}/api/offers`)).status, 405);
    assert.equal((await fetch(`${shop().origin}/api/items`, { method: "POST" })).status, 405);
    assert.equal((await fetch(`${shop().origin}/api/nothing`)).status, 404);
  });

  test("reservation decrements available stock by 1", async () => {
    const now = testDay();
    const id = roles.inStock;
    const before = await stockAt(now, id);
    assert.equal(before, item(id).stock);
    const { ref } = await offerAt(now, id);
    const response = await reserveAt(now, ref);
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["answer", "reservation_id"]);
    assert.match(body.reservation_id, /^[A-Z0-9-]{8,32}$/);
    assert.equal(await stockAt(now, id), before - 1);
  });

  test("after 15 minutes (x-test-now) the hold expires and available stock is restored", async () => {
    const now = testDay();
    const id = roles.inStock;
    const before = await stockAt(now, id);
    const { ref } = await offerAt(now, id);
    assert.equal((await reserveAt(now, ref)).status, 201);
    assert.equal(await stockAt(now + 15 * MINUTE_MS - 1, id), before - 1);
    assert.equal(await stockAt(now + 15 * MINUTE_MS, id), before);
  });

  test("second reservation for the same ref returns 409 duplicate and stock is unchanged", async () => {
    const now = testDay();
    const id = roles.inStockOther;
    const { ref } = await offerAt(now, id);
    assert.equal((await reserveAt(now, ref)).status, 201);
    const after = await stockAt(now, id);
    await expect409(await reserveAt(now, ref), "duplicate");
    // After the hold ends, the offer is still valid for 15 minutes, but one offer gives one
    // reservation only.
    await expect409(await reserveAt(now + 20 * MINUTE_MS, ref), "duplicate");
    assert.equal(await stockAt(now, id), after);
  });

  test("reservation for an expired offer returns 409 expired", async () => {
    const now = testDay();
    const id = roles.inStockOther;
    const before = await stockAt(now, id);
    const { ref } = await offerAt(now, id);
    // The offer is valid for 30 minutes: it ends at exactly issued_at + 30 minutes.
    await expect409(await reserveAt(now + 30 * MINUTE_MS, ref), "expired");
    assert.equal(await stockAt(now, id), before);
    assert.equal((await reserveAt(now + 30 * MINUTE_MS - 1, ref)).status, 201);
  });

  test("reservation when stock is 0 returns 409 out_of_stock and stock stays 0", async () => {
    const now = testDay();
    const id = roles.smallStock;
    const stock = item(id).stock;
    assert.equal(await stockAt(now, id), stock);
    // All offers are made while the item is in stock.
    const offers = [];
    for (let i = 0; i <= stock; i += 1) offers.push(await offerAt(now, id));
    for (const { kind } of offers) assert.equal(kind, "offer");
    for (const { ref } of offers.slice(0, stock)) assert.equal((await reserveAt(now, ref)).status, 201);
    assert.equal(await stockAt(now, id), 0);
    await expect409(await reserveAt(now, offers[stock].ref), "out_of_stock");
    assert.equal(await stockAt(now, id), 0);
    // While the holds last, a new offer for the item is signed as out of stock.
    const later = await offerAt(now, id);
    assert.equal(later.kind, "out_of_stock");
  });

  test("an offer of kind out_of_stock cannot be reserved: 409 out_of_stock", async () => {
    const now = testDay();
    const { ref, kind } = await offerAt(now, roles.outWithAlternative);
    assert.equal(kind, "out_of_stock");
    await expect409(await reserveAt(now, ref), "out_of_stock");
  });

  test("an alternative that holds use up is not offered", async () => {
    const now = testDay();
    const out = roles.outWithAlternative;
    const alternative = item(out).alternative_id;
    const stock = item(alternative).stock;
    for (let i = 0; i < stock; i += 1) {
      const { ref } = await offerAt(now, alternative);
      assert.equal((await reserveAt(now, ref)).status, 201);
    }
    const { ref } = await offerAt(now, out);
    const { statement } = await getEnvelope(ref);
    assert.equal(statement.alternative, null);
    // When the holds end, the alternative is offered again.
    const { ref: laterRef } = await offerAt(now + 15 * MINUTE_MS, out);
    assert.deepEqual((await getEnvelope(laterRef)).statement.alternative, { id: alternative, title: item(alternative).title });
  });

  test("parallel reservations on distinct refs for an item with stock k give exactly k reservations", async () => {
    const now = testDay();
    const id = roles.inStockOther;
    const stock = item(id).stock;
    const offers = [];
    for (let i = 0; i < stock + 3; i += 1) offers.push(await offerAt(now, id));
    const responses = await Promise.all(offers.map(({ ref }) => reserveAt(now, ref)));
    const statuses = responses.map((response) => response.status);
    assert.equal(statuses.filter((status) => status === 201).length, stock, statuses.join(","));
    for (const response of responses.filter((entry) => entry.status !== 201)) await expect409(response, "out_of_stock");
    assert.equal(await stockAt(now, id), 0);
  });

  test("POST /api/reservations for an unknown ref returns 409 not_found", async () => {
    const now = testDay();
    await expect409(await reserveAt(now, newRef()), "not_found");
  });

  test("POST /api/reservations refuses a bad request and creates no reservation", async () => {
    const now = testDay();
    const id = roles.smallStock;
    const before = await stockAt(now, id);
    const { ref } = await offerAt(now, id);
    const bad = [{ ref: ref.toLowerCase() }, { ref: "Stage 1 check" }, { ref, extra: true }, {}, { ref: 5 }, [], "not json"];
    for (const body of bad) {
      const response = await postReservation(body, clockAt(now));
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(typeof (await response.json()).error, "string");
    }
    const plain = await fetch(`${shop().origin}/api/reservations`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...clockAt(now) },
      body: JSON.stringify({ ref }),
    });
    assert.equal(plain.status, 415);
    assert.equal((await postReservation({ ref, pad: "x".repeat(5000) }, clockAt(now))).status, 413);
    assert.equal((await fetch(`${shop().origin}/api/reservations`)).status, 405);
    assert.equal(await stockAt(now, id), before);
    // The offer is still free to reserve.
    assert.equal((await reserveAt(now, ref)).status, 201);
  });

  test("x-test-now is ignored when TEST_CLOCK is not set", async () => {
    const plain = await startShop(config.site, { inspectorPort: config.inspectorPorts[1], port: config.plainPort });
    try {
      const response = await fetch(`${plain.origin}/api/offers`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-now": "2001-01-01T00:00:00.000Z" },
        body: JSON.stringify({ item_id: roles.inStock, city: "Kyiv" }),
      });
      assert.equal(response.status, 201);
      const { ref } = await response.json();
      const { statement } = await (await fetch(`${plain.origin}/api/offers/${ref}`)).json();
      assert.ok(Math.abs(Date.parse(statement.issued_at) - Date.now()) < MINUTE_MS, statement.issued_at);
      const reserve = await fetch(`${plain.origin}/api/reservations`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-now": new Date(Date.now() + 365 * 24 * 60 * MINUTE_MS).toISOString() },
        body: JSON.stringify({ ref }),
      });
      assert.equal(reserve.status, 201, await reserve.clone().text());
    } finally {
      await plain.stop();
    }
  });

  test("a reservation returns the shop's signed answer with the reservation id and the request time", async () => {
    const now = testDay();
    const { ref } = await offerAt(now, roles.inStock);
    const response = await reserveAt(now + 1000, ref);
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["answer", "reservation_id"]);
    const result = await verifyAnswer(body.answer, { keys: await getKeys(), expectedShop: config.origin });
    assert.equal(result.state, "answered", JSON.stringify(result));
    assert.deepEqual(result.statement, {
      v: 1,
      kind: "reservation",
      ref,
      shop: config.origin,
      reservation_id: body.reservation_id,
      answered_at: new Date(now + 1000).toISOString(),
    });
  });

  test("each refusal returns a signed answer that the shop's key verifies", async () => {
    const now = testDay();
    const keys = await getKeys();
    const { ref } = await offerAt(now, roles.inStockOther);
    assert.equal((await reserveAt(now, ref)).status, 201);
    const { ref: outRef } = await offerAt(now, roles.outWithAlternative);
    const { ref: oldRef } = await offerAt(now, roles.inStockOther);
    const unknown = newRef();
    const cases = [
      [ref, now + 1000, "duplicate"],
      [outRef, now + 2000, "out_of_stock"],
      [oldRef, now + 30 * MINUTE_MS, "expired"],
      [unknown, now + 3000, "not_found"],
    ];
    for (const [caseRef, time, reason] of cases) {
      const response = await reserveAt(time, caseRef);
      assert.equal(response.status, 409, reason);
      const { answer } = await response.json();
      const result = await verifyAnswer(answer, { keys, expectedShop: config.origin });
      assert.equal(result.state, "answered", reason);
      assert.deepEqual(result.statement, {
        v: 1,
        kind: "reservation_refused",
        ref: caseRef,
        shop: config.origin,
        reason,
        answered_at: new Date(time).toISOString(),
      });
    }
  });

  test("a bad reservation request gets no signed answer", async () => {
    const now = testDay();
    const response = await postReservation({ ref: "Stage 1 check" }, clockAt(now));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).answer, undefined);
  });

  test("a reservation with an earlier time still counts the holds made after that time", async () => {
    // Each request has its own time. A request that started earlier can write after a
    // request that started later. Its stock check must still count the later holds.
    const now = testDay();
    const id = roles.smallStock;
    const stock = item(id).stock;
    const offers = [];
    for (let i = 0; i <= stock; i += 1) offers.push(await offerAt(now, id));
    for (const { ref } of offers.slice(0, stock)) assert.equal((await reserveAt(now + 1000, ref)).status, 201);
    await expect409(await reserveAt(now, offers[stock].ref), "out_of_stock");
    assert.equal(await stockAt(now + 1000, id), 0);
  });
}

for (const config of SHOPS) {
  describe(config.name, () => defineShopTests(config));
}

describe("two shops", () => {
  test("an envelope from Volta fails verifyEnvelope with expectedShop=Northbeam (wrong_shop)", async () => {
    const [voltaConfig, northbeamConfig] = SHOPS;
    const volta = client(() => running.get("volta"));
    const northbeam = client(() => running.get("northbeam"));
    // A day of its own on the test clock, so the holds of other tests do not matter.
    const now = testDay();
    const { ref } = await volta.offerAt(now, voltaConfig.roles.inStock);
    const envelope = await volta.getEnvelope(ref);
    const at = new Date(now);
    // The signature is checked first, so the check uses Volta's own key: only the shop
    // in the statement is wrong.
    const keys = await volta.getKeys();
    const own = await verifyEnvelope(envelope, { expectedShop: voltaConfig.origin, keys, now: at });
    assert.equal(own.state, "confirmed");
    const result = await verifyEnvelope(envelope, { expectedShop: northbeamConfig.origin, keys, now: at });
    assert.deepEqual(result, { state: "unconfirmed", reason: "wrong_shop" });
    // With the key of Northbeam, the same envelope fails at the signature.
    const other = await verifyEnvelope(envelope, { expectedShop: northbeamConfig.origin, keys: await northbeam.getKeys(), now: at });
    assert.equal(other.state, "unconfirmed");
  });
});
