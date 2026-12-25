// HTTP tests for the signed outcomes and the hash chain of the promise ledger.
//
// The Worker runs in "wrangler dev" with a ledger key (LEDGER_SIGNING_JWK). A small key
// server in this process plays a signing shop: the tests sign offers and answers with its
// key. One test uses the real Volta Audio server for a reservation from start to end.

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../shared/canonical-json.js";
import { envelopeSha256, replayChain, verifyChain, verifyCheckpoint } from "../../shared/ledger-chain.js";
import { signAnswer, signStatement } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
import { startShop } from "./harness.mjs";
import { freePort, startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const MINUTE_MS = 60_000;
const SEED_FILE = new URL("../../worker/seed/demo-outcomes.sql", import.meta.url);

async function startKeyServer() {
  const jwk = await newSigningJwk();
  const publicKeys = { keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] };
  const server = http.createServer((request, response) => {
    if (request.url === "/.well-known/firm-offer-key.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(publicKeys));
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { jwk, origin: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((resolve) => server.close(resolve)) };
}

function offerFor(shop, overrides = {}) {
  const now = Date.now();
  return {
    v: 1,
    kind: "offer",
    ref: newRef(),
    shop,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Lviv",
    delivery_date: "2036-12-22",
    issued_at: new Date(now - MINUTE_MS).toISOString(),
    expires_at: new Date(now + 29 * MINUTE_MS).toISOString(),
    alternative: null,
    ...overrides,
  };
}

function post(worker, path, body) {
  return fetch(`${worker.origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: COMPARE },
    body: JSON.stringify(body),
  });
}

async function getJson(worker, path) {
  const response = await fetch(`${worker.origin}${path}`, { headers: { Origin: "https://evil.example" } });
  return { status: response.status, cors: response.headers.get("access-control-allow-origin"), body: await response.json() };
}

async function allEntries(worker) {
  const entries = [];
  let after = 0;
  for (;;) {
    const { body } = await getJson(worker, `/ledger/entries?after=${after}&limit=500`);
    entries.push(...body.entries);
    if (body.next === null) return entries;
    after = body.next;
  }
}

describe("signed outcomes and the ledger chain", () => {
  let shop;
  let worker;
  let ledgerJwk;

  before(async () => {
    shop = await startKeyServer();
    ledgerJwk = await newSigningJwk();
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      ALLOW_LOCAL_HTTP_SHOPS: "true",
      LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk),
      // The bad entries are ignored: a path after the origin, an upper-case host, no item.
      DEMO_ITEMS: `${shop.origin}#echo-mini, https://other.example/#sx-200, https://OTHER.example#sx-200, https://other.example`,
    });
  });

  after(async () => {
    await worker?.stop();
    await shop?.stop();
  });

  /** Record a new offer of the test shop. Return { id, statement }. */
  async function recorded(overrides = {}) {
    const statement = offerFor(shop.origin, overrides);
    const envelope = await signStatement(statement, shop.jwk, "k1");
    const response = await post(worker, "/ledger/promises", { envelope });
    assert.equal(response.status, 201, await response.clone().text());
    return { id: (await response.json()).id, statement };
  }

  function answer(statement, fields) {
    return signAnswer({ v: 1, ref: statement.ref, shop: statement.shop, answered_at: new Date().toISOString(), ...fields }, shop.jwk, "k1");
  }

  async function outcomeOf(id) {
    const { body } = await getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop.origin)}`);
    return body.promises.find((promise) => promise.id === id);
  }

  test("a reservation answer inside the offer time sets kept", async () => {
    const { id, statement } = await recorded();
    const response = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0001" }) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { id, outcome: "kept", changed: true });
    assert.equal(response.headers.get("access-control-allow-origin"), COMPARE);
    const promise = await outcomeOf(id);
    assert.equal(promise.outcome, "kept");
    assert.equal(promise.outcome_source, "signed_answer");
  });

  test("a signed out_of_stock refusal inside the offer time sets broken", async () => {
    const { id, statement } = await recorded();
    const response = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock" }) });
    assert.deepEqual(await response.json(), { id, outcome: "broken", changed: true });
  });

  test("a signed promise of a demo item counts under demo, and its signed outcome too", async () => {
    const before = (await getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop.origin)}`)).body;
    const { id, statement } = await recorded({ item: { id: "echo-mini", title: "Echo Mini (demo: last unit)" }, price: { amount_minor: 7900, currency: "EUR" } });
    const response = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock" }) });
    assert.deepEqual(await response.json(), { id, outcome: "broken", changed: true });
    const { body } = await getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop.origin)}`);
    assert.deepEqual(
      { count: body.count, kept: body.kept, broken: body.broken },
      { count: before.count, kept: before.kept, broken: before.broken },
    );
    assert.deepEqual(body.demo, { count: before.demo.count + 1, kept: before.demo.kept, broken: before.demo.broken + 1 });
    const promise = body.promises.find((entry) => entry.id === id);
    assert.equal(promise.demo, true);
    assert.equal(promise.outcome_source, "signed_answer");
    const entries = await allEntries(worker);
    assert.equal((await verifyChain(entries)).ok, true);
    const entry = entries.find((item) => item.body.type === "promise" && item.body.promise_id === id);
    assert.equal(entry.body.demo, true);
    assert.match(entry.body.signed_sha256, /^[0-9a-f]{64}$/);
  });

  test("a duplicate refusal and an answer after the offer time set no outcome", async () => {
    // The offer ends in 2 minutes: an answer at that time is inside the clock skew of the ledger.
    const { id, statement } = await recorded({ expires_at: new Date(Date.now() + 2 * MINUTE_MS).toISOString() });
    const duplicate = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "duplicate" }) });
    assert.deepEqual(await duplicate.json(), { id, outcome: null, changed: false });
    const late = await post(worker, "/ledger/answers", {
      answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock", answered_at: statement.expires_at }),
    });
    assert.deepEqual(await late.json(), { id, outcome: null, changed: false });
    assert.equal((await outcomeOf(id)).outcome, null);
  });

  test("a later answer does not change the outcome, an earlier one replaces it", async () => {
    const now = Date.now();
    const { id, statement } = await recorded({
      issued_at: new Date(now - 20 * MINUTE_MS).toISOString(),
      expires_at: new Date(now + 10 * MINUTE_MS).toISOString(),
    });
    const t = Date.parse(statement.issued_at);
    const at = (minutes) => new Date(t + minutes * MINUTE_MS).toISOString();
    const kept = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0002", answered_at: at(10) }) });
    assert.deepEqual(await kept.json(), { id, outcome: "kept", changed: true });
    const later = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock", answered_at: at(12) }) });
    assert.deepEqual(await later.json(), { id, outcome: "kept", changed: false });
    const before = (await allEntries(worker)).length;
    const earlier = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock", answered_at: at(5) }) });
    assert.deepEqual(await earlier.json(), { id, outcome: "broken", changed: true });
    assert.equal((await allEntries(worker)).length, before + 1);
    // A signed "broken" is final: the shop cannot erase it with a reservation answer that it
    // dates even earlier.
    const backdated = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0003", answered_at: at(1) }) });
    assert.deepEqual(await backdated.json(), { id, outcome: "broken", changed: false });
  });

  // An offer that expired some minutes ago, with the shop's answer from 10 minutes before that.
  async function lateRecord({ expiredMinutes = 5, fields = { kind: "reservation", reservation_id: "RSV-LATE0001" }, signer = shop.jwk } = {}) {
    const expires = Date.now() - expiredMinutes * MINUTE_MS;
    const statement = offerFor(shop.origin, {
      issued_at: new Date(expires - 30 * MINUTE_MS).toISOString(),
      expires_at: new Date(expires).toISOString(),
    });
    const signed = await signAnswer(
      { v: 1, ref: statement.ref, shop: statement.shop, answered_at: new Date(expires - 10 * MINUTE_MS).toISOString(), ...fields },
      signer,
      "k1",
    );
    return { statement, body: { envelope: await signStatement(statement, shop.jwk, "k1"), answer: signed } };
  }

  test("an expired offer with the shop's answer from before the expiry is recorded with its outcome", async () => {
    for (const [fields, outcome] of [
      [{ kind: "reservation", reservation_id: "RSV-LATE0001" }, "kept"],
      [{ kind: "reservation_refused", reason: "out_of_stock" }, "broken"],
    ]) {
      const { statement, body } = await lateRecord({ fields });
      const response = await post(worker, "/ledger/promises", body);
      assert.equal(response.status, 201, await response.clone().text());
      const result = await response.json();
      assert.deepEqual(result, { id: result.id, outcome, changed: true });
      const promise = await outcomeOf(result.id);
      assert.equal(promise.outcome, outcome);
      assert.equal(promise.outcome_source, "signed_answer");
      assert.ok(Date.parse(promise.recorded_at) > Date.parse(statement.expires_at), "the public data shows a late record");
      // The page can send the same record again after a lost reply.
      const again = await post(worker, "/ledger/promises", body);
      assert.equal(again.status, 200);
      assert.deepEqual(await again.json(), { id: result.id, duplicate: true, outcome, changed: false });
    }
    assert.equal((await verifyChain(await allEntries(worker))).ok, true);
  });

  test("an expired offer without a good answer from before the expiry returns 422 expired", async () => {
    const other = await newSigningJwk();
    const good = await lateRecord();
    const refused = [
      ["no answer", { envelope: good.body.envelope }],
      ["not an object", { ...good.body, answer: "text" }],
      ["another offer", { ...good.body, answer: (await lateRecord()).body.answer }],
      ["changed answer", { ...good.body, answer: { ...good.body.answer, statement: { ...good.body.answer.statement, reservation_id: "RSV-X" } } }],
      ["another key", (await lateRecord({ signer: other })).body],
      ["duplicate refusal", (await lateRecord({ fields: { kind: "reservation_refused", reason: "duplicate" } })).body],
      ["too old", (await lateRecord({ expiredMinutes: 24 * 60 + 1 })).body],
    ];
    const at = (time) => ({ kind: "reservation", reservation_id: "RSV-X", answered_at: new Date(time).toISOString() });
    for (const [name, offset] of [["at the expiry", 0], ["after the expiry", MINUTE_MS], ["before the offer", -36 * MINUTE_MS]]) {
      const { statement, body } = await lateRecord();
      refused.push([name, { ...body, answer: await answer(statement, at(Date.parse(statement.expires_at) + offset)) }]);
    }
    const before = (await allEntries(worker)).length;
    for (const [name, body] of refused) {
      const response = await post(worker, "/ledger/promises", body);
      assert.equal(response.status, 422, name);
      assert.deepEqual(await response.json(), { error: "expired" }, name);
    }
    assert.equal((await allEntries(worker)).length, before);
  });

  test("a second statement with the same ref does not change the terms of the recorded promise", async () => {
    // The shop records an offer that ends in 1 minute, and signs the same ref again with a later
    // end. The time of the answer is after the first end, so the answer gives no outcome. The
    // ledger allows an answer time up to 5 minutes from now, so the test does not have to wait.
    const now = Date.now();
    const { id, statement } = await recorded({ expires_at: new Date(now + MINUTE_MS).toISOString() });
    const longer = await signStatement({ ...statement, expires_at: new Date(now + 30 * MINUTE_MS).toISOString() }, shop.jwk, "k1");
    const late = await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0002", answered_at: new Date(now + MINUTE_MS + 1_000).toISOString() });
    const response = await post(worker, "/ledger/promises", { envelope: longer, answer: late });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { id, duplicate: true, other_terms: true });
    const promise = await outcomeOf(id);
    assert.equal(promise.expires_at, statement.expires_at);
    assert.equal(promise.outcome, null);
  });

  test("the ledger says when a repeated ref has other terms, and keeps the first terms", async () => {
    const { id, statement } = await recorded();
    const again = async (changes) => {
      const envelope = await signStatement({ ...statement, ...changes }, shop.jwk, "k1");
      const response = await post(worker, "/ledger/promises", { envelope });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const size = (await allEntries(worker)).length;
    assert.deepEqual(await again({ price: { amount_minor: 19900, currency: "EUR" } }), { id, duplicate: true, other_terms: true });
    assert.deepEqual(await again({ delivery_date: "2036-12-23" }), { id, duplicate: true, other_terms: true });
    assert.deepEqual(await again({ item: { id: "halo-h3", title: "Halo H3" } }), { id, duplicate: true, other_terms: true });
    // The same terms again are a normal repeat, also with a later issued_at, with the same end
    // in the other time form, with a new title, or with a field that a shop adds.
    assert.deepEqual(await again({}), { id, duplicate: true });
    assert.deepEqual(await again({ issued_at: new Date(Date.parse(statement.issued_at) + 1_000).toISOString() }), { id, duplicate: true });
    assert.deepEqual(await again({ item: { ...statement.item, title: "Sonar SX-200, black" } }), { id, duplicate: true });
    assert.deepEqual(await again({ note: "signed again" }), { id, duplicate: true });
    const wholeSecond = await recorded({ expires_at: new Date(Math.ceil(Date.now() / 1000) * 1000 + 10 * MINUTE_MS).toISOString() });
    const short = await signStatement({ ...wholeSecond.statement, expires_at: wholeSecond.statement.expires_at.replace(".000Z", "Z") }, shop.jwk, "k1");
    assert.deepEqual(await (await post(worker, "/ledger/promises", { envelope: short })).json(), { id: wholeSecond.id, duplicate: true });
    const promise = await outcomeOf(id);
    assert.equal(promise.price.amount_minor, 18900);
    assert.equal(promise.delivery_date, statement.delivery_date);
    assert.equal((await allEntries(worker)).length, size + 1);
  });

  test("an answer does not let in an expired offer with a bad signature", async () => {
    const { body } = await lateRecord();
    const envelope = { ...body.envelope, statement: { ...body.envelope.statement, price: { amount_minor: 1, currency: "EUR" } } };
    const response = await post(worker, "/ledger/promises", { ...body, envelope });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "bad_signature" });
  });

  test("a valid offer with an answer is recorded with its outcome, and a bad answer sets none", async () => {
    const statement = offerFor(shop.origin);
    const envelope = await signStatement(statement, shop.jwk, "k1");
    const bad = await signAnswer({ v: 1, kind: "reservation", ref: statement.ref, shop: shop.origin, reservation_id: "RSV-X", answered_at: new Date().toISOString() }, await newSigningJwk(), "k1");
    const first = await post(worker, "/ledger/promises", { envelope, answer: bad });
    assert.equal(first.status, 201);
    const { id, ...rest } = await first.json();
    assert.deepEqual(rest, {});
    assert.equal((await outcomeOf(id)).outcome, null);
    // The promise is recorded already: the answer still sets its outcome.
    const second = await post(worker, "/ledger/promises", { envelope, answer: await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0010" }) });
    assert.deepEqual(await second.json(), { id, duplicate: true, outcome: "kept", changed: true });
  });

  test("answers that the ledger refuses", async () => {
    const { statement } = await recorded();
    const other = await newSigningJwk();
    const wrongKey = await signAnswer({ v: 1, kind: "reservation", ref: statement.ref, shop: shop.origin, reservation_id: "RSV-X", answered_at: new Date().toISOString() }, other, "k1");
    assert.deepEqual(await (await post(worker, "/ledger/answers", { answer: wrongKey })).json(), { error: "bad_signature" });

    const unknown = await signAnswer({ v: 1, kind: "reservation", ref: newRef(), shop: shop.origin, reservation_id: "RSV-X", answered_at: new Date().toISOString() }, shop.jwk, "k1");
    const missing = await post(worker, "/ledger/answers", { answer: unknown });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "promise_not_found" });

    const future = await answer(statement, { kind: "reservation", reservation_id: "RSV-X", answered_at: new Date(Date.now() + 10 * MINUTE_MS).toISOString() });
    const early = await answer(statement, { kind: "reservation", reservation_id: "RSV-X", answered_at: new Date(Date.parse(statement.issued_at) - 6 * MINUTE_MS).toISOString() });
    for (const bad of [future, early]) {
      const response = await post(worker, "/ledger/answers", { answer: bad });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { error: "bad_answer_time" });
    }

    for (const body of [{}, { answer: "text" }, { envelope: {} }]) {
      assert.equal((await post(worker, "/ledger/answers", body)).status, 400, JSON.stringify(body));
    }
  });

  test("an offer from the future is refused, and the ledger takes an answer from the shop's clock error", async () => {
    const at = (minutes) => ({
      issued_at: new Date(Date.now() + minutes * MINUTE_MS).toISOString(),
      expires_at: new Date(Date.now() + (minutes + 30) * MINUTE_MS).toISOString(),
    });
    for (const minutes of [6, 24 * 60]) {
      const envelope = await signStatement(offerFor(shop.origin, at(minutes)), shop.jwk, "k1");
      const response = await post(worker, "/ledger/promises", { envelope });
      assert.equal(response.status, 422, `${minutes} minutes`);
      assert.deepEqual(await response.json(), { error: "bad_offer_time" });
    }
    // The page can send the record again when the offer started. The early refusal still counts.
    const started = offerFor(shop.origin, at(-1));
    const early = await answer(started, { kind: "reservation_refused", reason: "out_of_stock", answered_at: new Date(Date.now() - 25 * MINUTE_MS).toISOString() });
    const late = await post(worker, "/ledger/promises", { envelope: await signStatement(started, shop.jwk, "k1"), answer: early });
    assert.equal((await late.json()).outcome, "broken");
    const { id, statement } = await recorded(at(4));
    const refusal = await answer(statement, { kind: "reservation_refused", reason: "out_of_stock" });
    assert.deepEqual(await (await post(worker, "/ledger/answers", { answer: refusal })).json(), { id, outcome: "broken", changed: true });
  });

  test("a promise whose delivery date is over everywhere needs an answer that gives an outcome", async () => {
    const day = (hours) => new Date(Date.now() - hours * 60 * MINUTE_MS).toISOString().slice(0, 10);
    const over = offerFor(shop.origin, { delivery_date: day(36) });
    const envelope = await signStatement(over, shop.jwk, "k1");
    const refused = await post(worker, "/ledger/promises", { envelope });
    assert.equal(refused.status, 422);
    assert.deepEqual(await refused.json(), { error: "delivery_date_passed" });
    const reservation = await answer(over, { kind: "reservation", reservation_id: "RSV-OVER" });
    const taken = await post(worker, "/ledger/promises", { envelope, answer: reservation });
    assert.equal(taken.status, 201);
    const { id, outcome } = await taken.json();
    assert.equal(outcome, "kept");
    // The ledger knows this promise, so a repeat is a duplicate.
    assert.deepEqual(await (await post(worker, "/ledger/promises", { envelope })).json(), { id, duplicate: true });
    // In UTC-12 this date did not end yet.
    await recorded({ delivery_date: day(12) });
  });

  test("an answer of another shop for this ref finds no promise", async () => {
    const { statement } = await recorded();
    const second = await startKeyServer();
    try {
      const foreign = await signAnswer(
        { v: 1, kind: "reservation_refused", ref: statement.ref, shop: second.origin, reason: "out_of_stock", answered_at: new Date().toISOString() },
        second.jwk,
        "k1",
      );
      const response = await post(worker, "/ledger/answers", { answer: foreign });
      assert.equal(response.status, 404);
    } finally {
      await second.stop();
    }
  });

  test("the chain verifies, matches the promises API and adds no entry for a duplicate record", async () => {
    const { statement } = await recorded();
    const before = (await allEntries(worker)).length;
    const envelope = await signStatement(statement, shop.jwk, "k1");
    const again = await post(worker, "/ledger/promises", { envelope });
    assert.equal(again.status, 200);
    const entries = await allEntries(worker);
    assert.equal(entries.length, before);
    const check = await verifyChain(entries);
    assert.equal(check.ok, true, JSON.stringify(check));
    const replay = replayChain(entries).get(shop.origin);
    const { body } = await getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop.origin)}`);
    assert.deepEqual(
      { count: body.count, kept: body.kept, broken: body.broken, overdue: body.overdue, demo: body.demo },
      { count: replay.count, kept: replay.kept, broken: replay.broken, overdue: replay.overdue, demo: replay.demo },
    );
    for (const promise of body.promises) assert.equal(promise.outcome, replay.outcomes.get(promise.id));
  });

  test("the evidence hash is the hash of the answer as the shop signed it, without other fields", async () => {
    const { id, statement } = await recorded();
    const signed = await answer(statement, { kind: "reservation", reservation_id: "RSV-TEST0009" });
    const response = await post(worker, "/ledger/answers", { answer: { ...signed, note: "x".repeat(500) } });
    assert.deepEqual(await response.json(), { id, outcome: "kept", changed: true });
    const entry = (await allEntries(worker)).findLast((item) => item.body.type === "outcome" && item.body.promise_id === id);
    assert.equal(entry.body.evidence_sha256, await envelopeSha256(signed));
    const [row] = await worker.query(`SELECT outcome_evidence FROM promises WHERE id = ${id}`);
    assert.deepEqual(JSON.parse(row.outcome_evidence), signed);
  });

  test("no published hash is a hash of a stored statement without its signature", async () => {
    const text = JSON.stringify(await allEntries(worker));
    for (const row of await worker.query("SELECT statement FROM promises")) {
      const plain = createHash("sha256").update(canonicalJson(JSON.parse(row.statement))).digest("hex");
      assert.ok(!text.includes(plain), "the chain does not publish a hash that anyone can find by trial");
    }
  });

  test("a promise row without a chain entry (an older Worker during a deploy) gets one entry, then its outcome", async () => {
    await recorded();
    const statement = offerFor(shop.origin);
    const stored = Object.fromEntries(
      ["v", "kind", "ref", "shop", "item", "price", "delivery_date", "issued_at", "expires_at", "alternative"].map((field) => [field, statement[field]]),
    );
    const { signature } = await signStatement(statement, shop.jwk, "k1");
    // The older Worker writes a row without the new columns and without a chain entry.
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${shop.origin}', '${statement.ref}', '${JSON.stringify(stored)}', '${signature}', '${new Date().toISOString()}')`,
    );
    const [{ id }] = await worker.query(`SELECT id FROM promises WHERE ref = '${statement.ref}'`);
    const response = await post(worker, "/ledger/answers", { answer: await answer(statement, { kind: "reservation_refused", reason: "out_of_stock" }) });
    assert.deepEqual(await response.json(), { id, outcome: "broken", changed: true });
    const entries = await allEntries(worker);
    const check = await verifyChain(entries);
    assert.equal(check.ok, true, JSON.stringify(check));
    const own = entries.filter((entry) => entry.body.promise_id === id);
    assert.deepEqual(own.map((entry) => entry.body.type), ["promise", "outcome"]);
  });

  test("parallel records of different offers all get their own chain entry", async () => {
    const envelopes = await Promise.all([1, 2, 3, 4].map(() => signStatement(offerFor(shop.origin), shop.jwk, "k1")));
    const responses = await Promise.all(envelopes.map((envelope) => post(worker, "/ledger/promises", { envelope })));
    assert.deepEqual(responses.map((response) => response.status), [201, 201, 201, 201]);
    const ids = await Promise.all(responses.map(async (response) => (await response.json()).id));
    assert.equal(new Set(ids).size, 4);
    const entries = await allEntries(worker);
    assert.equal((await verifyChain(entries)).ok, true);
    for (const id of ids) assert.equal(entries.filter((entry) => entry.body.type === "promise" && entry.body.promise_id === id).length, 1);
  });

  test("no published entry has a ref, a signature or a city", async () => {
    const { body } = await getJson(worker, "/ledger/entries?after=0&limit=500");
    const text = JSON.stringify(body);
    const rows = await worker.query("SELECT ref, signature FROM promises");
    for (const row of rows) {
      assert.ok(!text.includes(row.ref), `entries do not show ${row.ref}`);
      if (row.signature) assert.ok(!text.includes(row.signature), "entries do not show a signature");
    }
    assert.ok(!text.includes("Lviv"));
  });

  test("entries and checkpoint have CORS *, and the checkpoint is signed over the head", async () => {
    const entries = await allEntries(worker);
    const key = await getJson(worker, "/ledger/key");
    assert.equal(key.status, 200);
    assert.equal(key.cors, "*");
    assert.deepEqual(key.body, { keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] });
    const checkpoint = await getJson(worker, "/ledger/checkpoint");
    assert.equal(checkpoint.status, 200);
    assert.equal(checkpoint.cors, "*");
    const result = await verifyCheckpoint(checkpoint.body, key.body);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.statement.log, "firm-offer-ledger");
    assert.equal(result.statement.size, entries.length);
    assert.equal(result.statement.head, entries.at(-1).hash);
    const page = await getJson(worker, "/ledger/entries?after=0&limit=2");
    assert.equal(page.cors, "*");
    assert.equal(page.body.entries.length, 2);
    assert.equal(page.body.next, 2);
    assert.equal((await getJson(worker, "/ledger/nothing")).status, 404);
  });
});

describe("a shop with a key pinned in the Worker config (SHOP_KEYS)", () => {
  // On production the Worker runs behind the Pages Function of the comparison site and cannot
  // get the key of a shop on another *.pages.dev site. The key of each demo shop is pinned in
  // SHOP_KEYS. These shops have no key server: a key fetch would fail.
  const PINNED = "https://pinned-shop.example";
  let jwk;
  let otherJwk;
  let worker;

  before(async () => {
    jwk = await newSigningJwk();
    otherJwk = await newSigningJwk();
    const keys = (key) => ({ keys: [{ kid: "k1", kty: key.kty, crv: key.crv, x: key.x }] });
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
      SHOP_KEYS: JSON.stringify({ [PINNED]: keys(jwk), "https://wrong-key.example": keys(otherJwk) }),
    });
  });

  after(async () => {
    await worker?.stop();
  });

  test("a promise and a signed answer of the shop go into the ledger without a key fetch", async () => {
    const statement = offerFor(PINNED);
    const recordedResponse = await post(worker, "/ledger/promises", { envelope: await signStatement(statement, jwk, "k1") });
    assert.equal(recordedResponse.status, 201, await recordedResponse.clone().text());
    const { id } = await recordedResponse.json();
    const reservation = await signAnswer(
      { v: 1, kind: "reservation", ref: statement.ref, shop: PINNED, reservation_id: "RSV-PINNED01", answered_at: new Date().toISOString() },
      jwk,
      "k1",
    );
    const answered = await post(worker, "/ledger/answers", { answer: reservation });
    assert.equal(answered.status, 200, await answered.clone().text());
    assert.deepEqual(await answered.json(), { id, outcome: "kept", changed: true });
  });

  test("the pinned key is the only key of the shop: another signature gives bad_signature", async () => {
    const statement = offerFor("https://wrong-key.example");
    const response = await post(worker, "/ledger/promises", { envelope: await signStatement(statement, jwk, "k1") });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "bad_signature" });
  });

  test("a shop that is not pinned still needs its key from its own site", async () => {
    const statement = offerFor("https://not-pinned.example");
    const response = await post(worker, "/ledger/promises", { envelope: await signStatement(statement, jwk, "k1") });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "key_unavailable" });
  });
});

describe("a pinned shop that also serves a key", () => {
  // The key server counts its requests. The Worker must use only the pinned key and never ask.
  let hits = 0;
  let shopJwk;
  let pinnedJwk;
  let server;
  let origin;
  let worker;

  before(async () => {
    shopJwk = await newSigningJwk();
    pinnedJwk = await newSigningJwk();
    const publicKeys = (key) => ({ keys: [{ kid: "k1", kty: key.kty, crv: key.crv, x: key.x }] });
    server = http.createServer((request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(publicKeys(shopJwk)));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      ALLOW_LOCAL_HTTP_SHOPS: "true",
      LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
      SHOP_KEYS: JSON.stringify({ [origin]: publicKeys(pinnedJwk) }),
    });
  });

  after(async () => {
    await worker?.stop();
    await new Promise((resolve) => server?.close(resolve) ?? resolve());
  });

  test("the Worker does not get the key from the shop's site, and the served key does not count", async () => {
    const served = await post(worker, "/ledger/promises", { envelope: await signStatement(offerFor(origin), shopJwk, "k1") });
    assert.equal(served.status, 422);
    assert.deepEqual(await served.json(), { error: "bad_signature" });
    const pinned = await post(worker, "/ledger/promises", { envelope: await signStatement(offerFor(origin), pinnedJwk, "k1") });
    assert.equal(pinned.status, 201, await pinned.clone().text());
    assert.equal(hits, 0);
  });
});

describe("the ledger chain on a database from before the chain", () => {
  let worker;

  before(async () => {
    worker = await startWorker({ LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()) });
    await worker.runFile(fileURLToPath(SEED_FILE));
  });

  after(async () => {
    await worker?.stop();
  });

  test("the first reads build one chain from the seeded rows, also when two run at once", async () => {
    const [first, second] = await Promise.all([
      getJson(worker, "/ledger/entries?after=0&limit=500"),
      getJson(worker, "/ledger/checkpoint"),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const entries = await allEntries(worker);
    assert.equal(entries.length, 18);
    assert.equal((await verifyChain(entries)).ok, true);
    assert.deepEqual(entries.slice(0, 2).map((entry) => [entry.body.type, entry.body.promise_id]), [["promise", 1], ["outcome", 1]]);
    for (const entry of entries) {
      if (entry.body.type === "promise") {
        assert.equal(entry.body.demo, true);
        assert.equal(entry.body.signed_sha256, null);
      } else {
        assert.equal(entry.body.source, "demo");
        assert.equal(entry.body.answered_at, null);
      }
    }
  });
});

describe("the ledger without a ledger key", () => {
  let worker;

  before(async () => {
    worker = await startWorker({});
  });

  after(async () => {
    await worker?.stop();
  });

  test("checkpoint and key answer 503, the other routes work", async () => {
    for (const path of ["/ledger/checkpoint", "/ledger/key"]) {
      const { status, body } = await getJson(worker, path);
      assert.equal(status, 503, path);
      assert.deepEqual(body, { error: "checkpoint_unavailable" });
    }
    assert.equal((await getJson(worker, "/ledger/promises?shop=https%3A%2F%2Fa.example")).status, 200);
    assert.equal((await getJson(worker, "/ledger/entries")).status, 200);
  });
});

describe("a reservation at the Volta Audio server, from start to end", () => {
  let shop;
  let worker;

  before(async () => {
    shop = await startShop("volta", { inspectorPort: await freePort(), port: await freePort() });
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      ALLOW_LOCAL_HTTP_SHOPS: "true",
      LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
      DEMO_ITEMS: `${shop.origin}#echo-mini`,
    });
  });

  after(async () => {
    await worker?.stop();
    await shop?.stop();
  });

  async function offer() {
    const created = await fetch(`${shop.origin}/api/offers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item_id: "echo-mini", city: "Kyiv" }),
    });
    const { ref } = await created.json();
    return (await fetch(`${shop.origin}/api/offers/${ref}`)).json();
  }

  async function reserve(ref) {
    const response = await fetch(`${shop.origin}/api/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref }),
    });
    return response.json();
  }

  test("two buyers, one unit: the first answer gives kept, the second gives broken", async () => {
    const first = await offer();
    const second = await offer();
    assert.equal(first.statement.kind, "offer");
    assert.equal(second.statement.kind, "offer");
    for (const envelope of [first, second]) assert.equal((await post(worker, "/ledger/promises", { envelope })).status, 201);
    const won = await reserve(first.statement.ref);
    const lost = await reserve(second.statement.ref);
    assert.equal(lost.reason, "out_of_stock");
    const kept = await post(worker, "/ledger/answers", { answer: won.answer });
    const broken = await post(worker, "/ledger/answers", { answer: lost.answer });
    assert.equal((await kept.json()).outcome, "kept");
    assert.equal((await broken.json()).outcome, "broken");
    const { body } = await getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop.origin)}`);
    // Echo Mini is a demo item, so both promises and their signed outcomes count as demo data.
    assert.deepEqual({ count: body.count, kept: body.kept, broken: body.broken }, { count: 0, kept: 0, broken: 0 });
    assert.deepEqual(body.demo, { count: 2, kept: 1, broken: 1 });
  });
});
