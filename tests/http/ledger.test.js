// HTTP tests for the promise ledger of the firm-offer-api Worker (Task 14).
//
// The Worker runs in "wrangler dev" on a free port (helpers/wrangler-dev.js). The Volta
// Audio shop runs in "wrangler pages dev" (harness.mjs) on a free port, because
// shop.test.js uses port 8791. A small key server in this process plays a second shop:
// the tests sign statements for it with their own key, for example an expired offer.

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { signStatement } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
import { startShop } from "./harness.mjs";
import { startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const OTHER_ORIGIN = "https://evil.example";
const MINUTE_MS = 60_000;
const SEED_FILE = new URL("../../worker/seed/demo-outcomes.sql", import.meta.url);
const DEMO_VOLTA = "https://voltaudio-shop.pages.dev";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Start a key server for a test shop. It answers GET /.well-known/firm-offer-key.json
 * and counts every request.
 *
 * :param answer: "key" (the default) sends the public key. "missing" sends the public key with status 404.
 *   "big" sends the public key with padding, so that the file is larger than 16 KB.
 */
async function startKeyServer({ answer = "key" } = {}) {
  const jwk = await newSigningJwk();
  const publicKeys = { keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] };
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    if (request.url === "/.well-known/firm-offer-key.json") {
      // "missing" sends the real key with status 404, so only the status check can refuse it.
      response.writeHead(answer === "missing" ? 404 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify(answer === "big" ? { ...publicKeys, pad: "x".repeat(20_000) } : publicKeys));
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    jwk,
    origin: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    requests: () => requests,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

function statementFor(shop, overrides = {}) {
  const now = Date.now();
  return {
    v: 1,
    kind: "offer",
    ref: newRef(),
    shop,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Kyiv",
    delivery_date: "2026-12-20",
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + 30 * MINUTE_MS).toISOString(),
    alternative: null,
    ...overrides,
  };
}

function postPromise(worker, body, { origin = COMPARE, headers = {} } = {}) {
  return fetch(`${worker.origin}/ledger/promises`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { Origin: origin } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function getPromises(worker, shop, { origin } = {}) {
  const query = shop === undefined ? "" : `?shop=${encodeURIComponent(shop)}`;
  return fetch(`${worker.origin}/ledger/promises${query}`, { headers: origin ? { Origin: origin } : {} });
}

async function rowsFor(worker, shop) {
  return worker.query(`SELECT * FROM promises WHERE shop = '${shop.replaceAll("'", "''")}'`);
}

describe("promise ledger", () => {
  let shop;
  let keyServer;
  let worker;

  before(async () => {
    const shopPort = await freePort();
    [shop, keyServer] = await Promise.all([startShop("volta", { inspectorPort: await freePort(), port: shopPort }), startKeyServer()]);
    worker = await startWorker({ COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true" });
  });

  after(async () => {
    await worker?.stop();
    await shop?.stop();
    await keyServer?.stop();
  });

  /** Ask the Volta server for an offer and return its signed envelope. */
  async function voltaEnvelope(itemId = "sx-200", city = "Kyiv") {
    const created = await fetch(`${shop.origin}/api/offers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item_id: itemId, city }),
    });
    assert.equal(created.status, 201, await created.clone().text());
    const { ref } = await created.json();
    const response = await fetch(`${shop.origin}/api/offers/${ref}`);
    assert.equal(response.status, 200);
    return response.json();
  }

  /** Run the request and return the events of its log lines with this word in the name. */
  async function eventsOf(word, send) {
    const mark = worker.log().length;
    await send();
    const events = () =>
      worker.log().slice(mark).split("\n").filter((line) => line.includes('{"event":"')).map((line) => JSON.parse(line.slice(line.indexOf("{"))))
        .filter((entry) => entry.event.includes(word));
    const end = Date.now() + 5_000;
    while (events().length === 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
    return events();
  }

  test("the log gives the reason of each refusal, and no line for a good answer", async () => {
    const envelope = await voltaEnvelope();
    const changed = { ...envelope, statement: { ...envelope.statement, city: "Lviv" } };
    const refusals = async (send, expected) => assert.deepEqual(await eventsOf("ledger_refused", send), [{ event: "ledger_refused", ...expected }]);
    await refusals(() => postPromise(worker, { envelope: changed }), { method: "POST", path: "/ledger/promises", status: 422, reason: "bad_signature" });
    await refusals(() => postPromise(worker, "{}"), { method: "POST", path: "/ledger/promises", status: 400, reason: "bad_request" });
    await refusals(() => fetch(`${worker.origin}/ledger/secret-name`), { method: "GET", path: "other", status: 404, reason: "not_found" });
    const mark = worker.log().length;
    assert.equal((await getPromises(worker, shop.origin)).status, 200);
    await refusals(() => getPromises(worker, "no origin"), { method: "GET", path: "/ledger/promises", status: 400, reason: "bad_request" });
    assert.equal(worker.log().slice(mark).split("ledger_refused").length, 2);
    assert.equal(worker.log().includes(envelope.statement.ref), false);
  });

  test("POST a valid signed offer returns 201 with an id", async () => {
    const envelope = await voltaEnvelope();
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 201, await response.clone().text());
    const body = await response.json();
    assert.ok(Number.isSafeInteger(body.id) && body.id > 0, `id is a positive integer: ${JSON.stringify(body)}`);
    assert.equal(body.duplicate, undefined);
  });

  test("same shop and ref again returns 200 duplicate:true and count stays 1", async () => {
    const envelope = await voltaEnvelope("halo-h3", "Lviv");
    const first = await postPromise(worker, { envelope });
    assert.equal(first.status, 201);
    const { id } = await first.json();

    const second = await postPromise(worker, { envelope });
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { id, duplicate: true });

    const rows = await rowsFor(worker, shop.origin);
    assert.equal(rows.filter((row) => row.ref === envelope.statement.ref).length, 1);
  });

  test("envelope with a changed price returns 422 bad_signature and stores nothing", async () => {
    const envelope = await voltaEnvelope();
    envelope.statement.price.amount_minor -= 1000;
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "bad_signature" });
    const rows = await rowsFor(worker, shop.origin);
    assert.equal(rows.filter((row) => row.ref === envelope.statement.ref).length, 0);
  });

  test("envelope whose shop key cannot be fetched returns 422 key_unavailable", async () => {
    const closedPort = await freePort();
    const statement = statementFor(`http://127.0.0.1:${closedPort}`);
    const envelope = await signStatement(statement, keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "key_unavailable" });
  });

  test("a shop origin with a path gets 422 key_unavailable and no key request", async () => {
    const before = keyServer.requests();
    const envelope = await signStatement(statementFor(`${keyServer.origin}/moved`), keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "key_unavailable" });
    assert.equal(keyServer.requests(), before);
  });

  test("a key address that redirects gives 422 key_unavailable", async () => {
    // The redirect server sends the key request on to the key server, which has the right key.
    const redirect = http.createServer((request, response) => {
      response.writeHead(302, { location: `${keyServer.origin}/.well-known/firm-offer-key.json` });
      response.end();
    });
    await new Promise((resolve) => redirect.listen(0, "127.0.0.1", resolve));
    try {
      const shopOrigin = `http://127.0.0.1:${redirect.address().port}`;
      const envelope = await signStatement(statementFor(shopOrigin), keyServer.jwk, "k1");
      const response = await postPromise(worker, { envelope });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: "key_unavailable" });
    } finally {
      await new Promise((resolve) => redirect.close(resolve));
    }
  });

  test("a shop on http at a host other than 127.0.0.1 gets 422 key_unavailable and no key request", async () => {
    const before = keyServer.requests();
    const envelope = await signStatement(statementFor(`http://localhost:${keyServer.port}`), keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "key_unavailable" });
    assert.equal(keyServer.requests(), before);
  });

  test("a key address that answers 404 gives 422 key_unavailable", async () => {
    const missing = await startKeyServer({ answer: "missing" });
    try {
      const envelope = await signStatement(statementFor(missing.origin), missing.jwk, "k1");
      const response = await postPromise(worker, { envelope });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: "key_unavailable" });
      assert.equal(missing.requests(), 1);
    } finally {
      await missing.stop();
    }
  });

  test("a key file over 16 KB gives 422 key_unavailable", async () => {
    const big = await startKeyServer({ answer: "big" });
    try {
      const envelope = await signStatement(statementFor(big.origin), big.jwk, "k1");
      const response = await postPromise(worker, { envelope });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: "key_unavailable" });
    } finally {
      await big.stop();
    }
  });

  test("an envelope without a valid signature or kid gets 422 bad_signature and no key request", async () => {
    const signed = await signStatement(statementFor(keyServer.origin), keyServer.jwk, "k1");
    const before = keyServer.requests();
    for (const envelope of [
      { statement: signed.statement, kid: "k1" },
      { statement: signed.statement, kid: "k1", signature: "AAAA" },
      { statement: signed.statement, signature: signed.signature },
    ]) {
      const response = await postPromise(worker, { envelope });
      assert.equal(response.status, 422, JSON.stringify(envelope));
      assert.deepEqual(await response.json(), { error: "bad_signature" });
    }
    assert.equal(keyServer.requests(), before);
  });

  test("signed fields outside the contract are not stored", async () => {
    const statement = { ...statementFor(keyServer.origin), buyer_note: "Ivan Petrenko, +380 44 000 0000" };
    const envelope = await signStatement(statement, keyServer.jwk, "k1");
    assert.equal((await postPromise(worker, { envelope })).status, 201);
    const [row] = (await rowsFor(worker, keyServer.origin)).filter((entry) => entry.ref === statement.ref);
    assert.deepEqual(Object.keys(JSON.parse(row.statement)).sort(), [
      "alternative", "delivery_date", "expires_at", "issued_at", "item", "kind", "price", "ref", "shop", "v",
    ]);
  });

  test("signed fields inside item, price and alternative outside the contract are not stored or published", async () => {
    const statement = statementFor(keyServer.origin, {
      item: { deliver_to: "SECRET-ADDRESS", title: "Sonar SX-200", id: "sx-200" },
      price: { quoted_for: "SECRET-CUSTOMER", currency: "EUR", amount_minor: 20919 },
      alternative: { id: "sx-100", title: "Sonar SX-100", note: "SECRET-NOTE" },
    });
    const envelope = await signStatement(statement, keyServer.jwk, "k1");
    assert.equal((await postPromise(worker, { envelope })).status, 201);
    const [row] = (await rowsFor(worker, keyServer.origin)).filter((entry) => entry.ref === statement.ref);
    const stored = JSON.parse(row.statement);
    assert.deepEqual(stored.item, { id: "sx-200", title: "Sonar SX-200" });
    assert.deepEqual(stored.price, { amount_minor: 20919, currency: "EUR" });
    assert.deepEqual(stored.alternative, { id: "sx-100", title: "Sonar SX-100" });
    const entries = await (await fetch(`${worker.origin}/ledger/entries`)).text();
    const promises = await (await getPromises(worker, keyServer.origin)).text();
    for (const text of [entries, promises]) {
      assert.match(text, /20919/);
      assert.doesNotMatch(text, /SECRET/);
    }
  });

  test("POST /ledger/promises accepts an offer with set and terms", async () => {
    // A unique price finds the record in GET, because GET does not show the ref.
    const statement = statementFor(keyServer.origin, { price: { amount_minor: 20917, currency: "EUR" }, set: newRef(), terms: "express" });
    const envelope = await signStatement(statement, keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 201, await response.clone().text());
    const body = await (await getPromises(worker, keyServer.origin)).json();
    const recorded = body.promises.filter((promise) => promise.price?.amount_minor === 20917);
    assert.equal(recorded.length, 1, JSON.stringify(body.promises));
    assert.equal(recorded[0].delivery_date, statement.delivery_date);
  });

  test("a signed offer from a second shop is recorded with that shop's key", async () => {
    const envelope = await signStatement(statementFor(keyServer.origin), keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 201, await response.clone().text());
  });

  test("an expired offer returns 422 expired", async () => {
    const now = Date.now();
    const statement = statementFor(keyServer.origin, {
      issued_at: new Date(now - 60 * MINUTE_MS).toISOString(),
      expires_at: new Date(now - 30 * MINUTE_MS).toISOString(),
    });
    const envelope = await signStatement(statement, keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "expired" });
  });

  test("out_of_stock statement returns 422 out_of_stock", async () => {
    const envelope = await voltaEnvelope("pulse-mini");
    assert.equal(envelope.statement.kind, "out_of_stock");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "out_of_stock" });
  });

  test("stored record has no city", async () => {
    const envelope = await voltaEnvelope("ember-anc-700", "Odesa");
    assert.equal((await postPromise(worker, { envelope })).status, 201);
    const [row] = (await rowsFor(worker, shop.origin)).filter((entry) => entry.ref === envelope.statement.ref);
    assert.ok(row, "the record exists");
    const statement = JSON.parse(row.statement);
    assert.equal(Object.hasOwn(statement, "city"), false);
    assert.ok(!JSON.stringify(row).includes("Odesa"), "no column holds the city");
    assert.equal(statement.price.amount_minor, envelope.statement.price.amount_minor);
  });

  test("GET ?shop= returns signed counts, demo counts and promises without city or signature", async () => {
    const response = await getPromises(worker, shop.origin);
    assert.equal(response.status, 200);
    const body = await response.json();
    const rows = await rowsFor(worker, shop.origin);
    assert.equal(body.shop, shop.origin);
    assert.equal(body.count, rows.length);
    assert.ok(body.count >= 3);
    assert.equal(body.kept, 0);
    assert.equal(body.broken, 0);
    assert.equal(body.overdue, 0);
    assert.deepEqual(body.demo, { count: 0, kept: 0, broken: 0 });
    assert.equal(body.promises.length, body.count);
    for (const promise of body.promises) {
      assert.equal(Object.hasOwn(promise, "city"), false);
      assert.equal(Object.hasOwn(promise, "signature"), false);
      // With the ref, anyone can get the full envelope, city included, from the shop.
      assert.equal(Object.hasOwn(promise, "ref"), false);
      assert.equal(promise.outcome, null);
      assert.equal(promise.outcome_source, null);
      assert.equal(promise.demo, false);
      assert.ok(promise.item && promise.price && promise.delivery_date && promise.expires_at && promise.recorded_at);
    }
    assert.ok(!JSON.stringify(body).includes("Odesa"));
    for (const row of rows) assert.ok(!JSON.stringify(body).includes(row.ref), `GET does not show the ref ${row.ref}`);
  });

  test("GET for a shop with no records returns count 0", async () => {
    const response = await getPromises(worker, "https://unknown-shop.example");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(
      { count: body.count, kept: body.kept, broken: body.broken, promises: body.promises },
      { count: 0, kept: 0, broken: 0, promises: [] },
    );
  });

  test("GET without a shop or with a shop that is not an origin returns 400 with CORS *", async () => {
    for (const shopParam of [undefined, "voltaudio-shop.pages.dev", "https://voltaudio-shop.pages.dev/path"]) {
      const response = await getPromises(worker, shopParam, { origin: OTHER_ORIGIN });
      assert.equal(response.status, 400, String(shopParam));
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
    }
  });

  test("the demo seed counts apart from signed records and marks each demo promise", async () => {
    await worker.runFile(fileURLToPath(SEED_FILE));
    const body = await (await getPromises(worker, DEMO_VOLTA)).json();
    assert.deepEqual({ count: body.count, kept: body.kept, broken: body.broken, overdue: body.overdue }, { count: 0, kept: 0, broken: 0, overdue: 0 });
    assert.deepEqual(body.demo, { count: 5, kept: 4, broken: 1 });
    assert.equal(body.promises.length, 5);
    for (const promise of body.promises) {
      assert.equal(promise.demo, true);
      assert.equal(promise.outcome_source, "demo");
    }
  });

  test("POST from an origin other than the comparison site gets no CORS header", async () => {
    const envelope = await signStatement(statementFor(keyServer.origin), keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope }, { origin: OTHER_ORIGIN });
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    const own = await postPromise(worker, { envelope }, { origin: COMPARE });
    assert.equal(own.headers.get("access-control-allow-origin"), COMPARE);
  });

  test("preflight from the comparison site allows POST and Content-Type, other origins get no CORS", async () => {
    const preflight = (origin) =>
      fetch(`${worker.origin}/ledger/promises`, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
      });
    const own = await preflight(COMPARE);
    assert.equal(own.status, 204);
    assert.equal(own.headers.get("access-control-allow-origin"), COMPARE);
    assert.match(own.headers.get("access-control-allow-methods"), /POST/);
    assert.match(own.headers.get("access-control-allow-headers").toLowerCase(), /content-type/);
    const other = await preflight(OTHER_ORIGIN);
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });

  test("a GET preflight from any origin gets CORS *", async () => {
    const response = await fetch(`${worker.origin}/ledger/promises`, {
      method: "OPTIONS",
      headers: { Origin: OTHER_ORIGIN, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-trace" },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("access-control-allow-methods"), /GET/);
    assert.doesNotMatch(response.headers.get("access-control-allow-methods"), /POST/);
    // "*" allows every header for a request without credentials.
    const allowed = response.headers.get("access-control-allow-headers").toLowerCase();
    assert.ok(allowed === "*" || allowed.split(/\s*,\s*/).includes("x-trace"), allowed);
  });

  test("GET has CORS *", async () => {
    const response = await getPromises(worker, shop.origin, { origin: OTHER_ORIGIN });
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
  });

  test("POST without a JSON content type returns 415", async () => {
    const envelope = await voltaEnvelope();
    const response = await postPromise(worker, JSON.stringify({ envelope }), { headers: { "content-type": "text/plain" } });
    assert.equal(response.status, 415);
  });

  test("POST with a body that is not JSON or has no envelope returns 400", async () => {
    for (const body of ["{not json", "{}", JSON.stringify({ envelope: "text" }), "[]"]) {
      const response = await postPromise(worker, body);
      assert.equal(response.status, 400, body);
      assert.deepEqual(await response.json(), { error: "bad_request" });
    }
  });

  test("POST with a body over 8192 bytes returns 413", async () => {
    const response = await postPromise(worker, JSON.stringify({ envelope: { pad: "x".repeat(9000) } }));
    assert.equal(response.status, 413);
  });

  test("POST with a streamed body over 8192 bytes and no Content-Length returns 413", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ envelope: { pad: "x".repeat(9000) } }));
    const body = new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 1000) controller.enqueue(bytes.slice(offset, offset + 1000));
        controller.close();
      },
    });
    const response = await fetch(`${worker.origin}/ledger/promises`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: COMPARE },
      body,
      duplex: "half",
    });
    assert.equal(response.status, 413);
  });

  test("other methods on the ledger path return 405", async () => {
    const response = await fetch(`${worker.origin}/ledger/promises`, { method: "DELETE" });
    assert.equal(response.status, 405);
  });
});

describe("promise ledger with the default variables", () => {
  let keyServer;
  let worker;

  before(async () => {
    keyServer = await startKeyServer();
    worker = await startWorker({});
  });

  after(async () => {
    await worker?.stop();
    await keyServer?.stop();
  });

  test("a shop on http://127.0.0.1 gets 422 key_unavailable and no key request", async () => {
    const envelope = await signStatement(statementFor(keyServer.origin), keyServer.jwk, "k1");
    const response = await postPromise(worker, { envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "key_unavailable" });
    assert.equal(keyServer.requests(), 0);
  });

  test("POST from the production comparison site gets CORS", async () => {
    const response = await postPromise(worker, "{}", { origin: "https://firm-offer.pages.dev" });
    assert.equal(response.headers.get("access-control-allow-origin"), "https://firm-offer.pages.dev");
  });
});
