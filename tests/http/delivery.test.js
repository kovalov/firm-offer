// HTTP tests of the signed delivery reports: POST /api/demo/delivery of Volta Audio
// (shop-server/handlers.js) and POST /ledger/deliveries of the ledger Worker.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { envelopeSha256, replayChain, verifyChain } from "../../shared/ledger-chain.js";
import { signAnswer, signDelivery, signStatement, verifyDelivery } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
import { startShop } from "./harness.mjs";
import { freePort, startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const VERIFY_SCRIPT = fileURLToPath(new URL("../../scripts/verify-ledger.mjs", import.meta.url));
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10);

function post(origin, route, body, headers = {}) {
  return fetch(`${origin}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: COMPARE, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function chainOf(worker) {
  return (await (await fetch(`${worker.origin}/ledger/entries`)).json()).entries;
}

async function ledgerOf(worker, shop) {
  return (await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(shop)}`)).json();
}

describe("Report a delivery (demo): the server of the shop", () => {
  let shop;
  let day = 10;
  // Each test runs on its own later day, so the limits of one test do not change another.
  const testDay = () => Math.floor(Date.now() / DAY_MS + (day += 2)) * DAY_MS + 60 * MINUTE_MS;

  before(async () => {
    shop = await startShop("volta", { inspectorPort: await freePort(), port: await freePort(), testClock: true });
  });
  after(async () => shop?.stop());

  let visitors = 0;
  const newVisitor = () => `198.51.100.${(visitors += 1)}`;
  const at = (time, visitor = newVisitor()) => ({ "x-test-now": new Date(time).toISOString(), "CF-Connecting-IP": visitor });
  const deliver = (body, time, visitor) => post(shop.origin, "/api/demo/delivery", body, at(time, visitor));

  async function offer(time, itemId = "echo-mini") {
    const response = await post(shop.origin, "/api/offers", { item_id: itemId, city: "Lviv" }, at(time));
    assert.equal(response.status, 201);
    return (await response.json()).ref;
  }
  async function reserved(time, itemId) {
    const ref = await offer(time, itemId);
    assert.equal((await post(shop.origin, "/api/reservations", { ref }, at(time))).status, 201);
    return ref;
  }
  const stock = async (time) => assert.equal((await post(shop.origin, "/api/demo/stock", { item_id: "echo-mini", stock: 5 }, at(time))).status, 200);

  test("signs the promised day and 2 days later, and compares them with the promised date", async () => {
    const time = testDay();
    await stock(time);
    const keys = await (await fetch(`${shop.origin}/.well-known/firm-offer-key.json`)).json();
    // The delivery to Lviv takes 2 days.
    const promised = dateOf(time + 2 * DAY_MS);
    for (const [daysLate, result] of [[0, "on_time"], [2, "late"]]) {
      const ref = await reserved(time);
      const response = await deliver({ ref, days_late: daysLate }, time + 1000);
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      assert.deepEqual((await verifyDelivery(body.report, { keys, expectedShop: shop.origin })).statement, {
        v: 1, kind: "delivery_report", ref, shop: shop.origin, source: "demo-owner",
        delivered_on: dateOf(time + (2 + daysLate) * DAY_MS), reported_at: new Date(time + 1000).toISOString(),
      });
      assert.deepEqual([body.promised_date, body.result, body.repeated], [promised, result, false]);
      // This server has no ledger. The report still exists, and the answer says so.
      assert.deepEqual(body.ledger, { recorded: false, error: "ledger_unavailable" });
    }
  });

  test("the first report is final: another choice gets the same signed report", async () => {
    const time = testDay();
    await stock(time);
    const ref = await reserved(time);
    const [first, second] = await Promise.all([deliver({ ref, days_late: 0 }, time), deliver({ ref, days_late: 2 }, time)]);
    const bodies = [await first.json(), await second.json()];
    assert.deepEqual(bodies[0].report, bodies[1].report);
    assert.deepEqual(bodies.map((body) => body.repeated).sort(), [false, true]);
    const later = await (await deliver({ ref, days_late: 2 }, time + DAY_MS)).json();
    assert.deepEqual([later.report, later.repeated], [bodies[0].report, true]);
  });

  test("takes only a reserved offer of the demo item, and only the two choices", async () => {
    const time = testDay();
    await stock(time);
    const open = await offer(time);
    const cases = [
      [{ ref: open, days_late: 0 }, 409, "not_reserved"],
      [{ ref: await reserved(time, "sx-200"), days_late: 0 }, 403, "not_a_demo_item"],
      [{ ref: "ZZZZZZZZ", days_late: 0 }, 404, "offer_not_found"],
      [{ ref: open, days_late: 1 }, 400, "bad_request"],
      [{ ref: open, days_late: "0" }, 400, "bad_request"],
      [{ ref: open }, 400, "bad_request"],
      [{ ref: "abc", days_late: 0 }, 400, "bad_request"],
      [{ ref: open, days_late: 0, delivered_on: "2027-01-01" }, 400, "bad_request"],
      ["not json", 400, "bad_request"],
    ];
    for (const [body, status, code] of cases) {
      const response = await deliver(body, time);
      assert.equal(response.status, status, JSON.stringify(body));
      assert.deepEqual(await response.json(), { error: code });
    }
    assert.equal((await fetch(`${shop.origin}/api/demo/delivery`)).status, 405);
    const plain = await post(shop.origin, "/api/demo/delivery", { ref: open, days_late: 0 }, { ...at(time), "content-type": "text/plain" });
    assert.equal(plain.status, 415);
  });

  test("one visitor gets 5 new reports a minute, and a repeated request is free", async () => {
    const time = testDay();
    const visitor = newVisitor();
    const refs = [];
    for (let index = 0; index < 6; index += 1) {
      if (index % 5 === 0) await stock(time + index);
      refs.push(await reserved(time + index));
    }
    for (const ref of refs.slice(0, 5)) assert.equal((await deliver({ ref, days_late: 0 }, time + 1000, visitor)).status, 200);
    const limited = await deliver({ ref: refs[5], days_late: 0 }, time + 1000, visitor);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.deepEqual(await limited.json(), { error: "too_many_reports" });
    assert.equal((await deliver({ ref: refs[0], days_late: 0 }, time + 1000, visitor)).status, 200);
    // A refused report stores nothing. One minute later the visitor can choose again.
    const later = await (await deliver({ ref: refs[5], days_late: 2 }, time + 2 * MINUTE_MS, visitor)).json();
    assert.deepEqual([later.result, later.repeated], ["late", false]);
  });
});

describe("Report a delivery (demo): from the shop to the public ledger", () => {
  let shop;
  let worker;
  let demoItems;
  let dir;
  let keyFile;

  before(async () => {
    const name = `ledger-${randomUUID().slice(0, 8)}`;
    const port = await freePort();
    const ledgerJwk = await newSigningJwk();
    demoItems = `http://127.0.0.1:${port}#echo-mini`;
    worker = await startWorker(
      { COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true", LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk), DEMO_ITEMS: demoItems },
      { name },
    );
    shop = await startShop("volta", { inspectorPort: await freePort(), port, ledger: name });
    dir = await mkdtemp(path.join(os.tmpdir(), "delivery-verify-"));
    keyFile = path.join(dir, "ledger-key.json");
    await writeFile(keyFile, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] }));
  });
  after(async () => {
    await shop?.stop();
    await worker?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const verify = () =>
    new Promise((resolve) => {
      execFile(process.execPath, [VERIFY_SCRIPT, worker.origin, "--key", keyFile, "--demo-items", demoItems], (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, output: stdout + stderr, last: stdout.trim().split("\n").at(-1) }),
      );
    });

  test("a report before the promise waits, and the same report counts after the promise is recorded", async () => {
    const { ref } = await (await post(shop.origin, "/api/offers", { item_id: "echo-mini", city: "Lviv" })).json();
    const { answer } = await (await post(shop.origin, "/api/reservations", { ref })).json();
    const early = await (await post(shop.origin, "/api/demo/delivery", { ref, days_late: 2 })).json();
    assert.deepEqual(early.ledger, { recorded: false, error: "promise_not_found" });

    const envelope = await (await fetch(`${shop.origin}/api/offers/${ref}`)).json();
    assert.equal((await post(worker.origin, "/ledger/promises", { envelope })).status, 201);
    assert.equal((await post(worker.origin, "/ledger/answers", { answer })).status, 200);
    const sent = await (await post(shop.origin, "/api/demo/delivery", { ref, days_late: 2 })).json();
    assert.deepEqual([sent.repeated, sent.report, sent.ledger], [true, early.report, { recorded: true, seq: 3 }]);
    // Again: the same entry, and nothing new.
    const again = await (await post(shop.origin, "/api/demo/delivery", { ref, days_late: 0 })).json();
    assert.deepEqual(again.ledger, { recorded: true, seq: 3 });

    const entries = await chainOf(worker);
    assert.equal(entries.length, 3);
    const { recorded_at: recordedAt, ...entry } = entries[2].body;
    assert.ok(Date.parse(recordedAt));
    // The entry gives no offer code, and it does not say "late": the reader compares the dates.
    assert.deepEqual(entry, {
      type: "delivery", seq: 3, promise_id: 1, shop: shop.origin, delivered_on: sent.report.statement.delivered_on, source: "demo-owner",
      reported_at: sent.report.statement.reported_at, evidence_sha256: await envelopeSha256(sent.report),
    });
    assert.equal((await verifyChain(entries)).ok, true);

    const ledger = await ledgerOf(worker, shop.origin);
    assert.deepEqual(ledger.demo, { count: 1, kept: 1, broken: 0 });
    assert.deepEqual(ledger.delivery, { on_time: 0, late: 0, demo: { on_time: 0, late: 1 } });
    assert.deepEqual(ledger.promises[0].delivery, {
      delivered_on: sent.report.statement.delivered_on, result: "late", source: "demo-owner", reported_at: sent.report.statement.reported_at,
    });
    assert.equal(ledger.promises[0].outcome, "kept");
    assert.doesNotMatch(JSON.stringify([ledger, entries]), new RegExp(`${ref}|Lviv`));
  });

  test("verify-ledger.mjs compares the dates itself and finds a date changed past the chain", async () => {
    const honest = await verify();
    assert.equal(honest.code, 0, honest.output);
    assert.match(honest.stdout, /Deliveries: 1 reported by the shops, 0 on time and 1 late by the signed dates\./);

    const [row] = await worker.query("SELECT id, delivered_on, json_extract(statement, '$.delivery_date') AS promised FROM promises WHERE delivery_seq IS NOT NULL");
    await worker.query(`UPDATE promises SET delivered_on = '${row.promised}' WHERE id = ${row.id}`);
    const changed = await verify();
    assert.equal(changed.last, `FAIL: api_mismatch for ${shop.origin}`);
    await worker.query(`UPDATE promises SET delivered_on = '${row.delivered_on}' WHERE id = ${row.id}`);
    assert.equal((await verify()).code, 0);
  });
});

describe("POST /ledger/deliveries", () => {
  const SHOP = "https://shop.example";
  let worker;
  let jwk;

  before(async () => {
    jwk = await newSigningJwk();
    const { d, ...publicJwk } = jwk;
    worker = await startWorker(
      {
        COMPARE_ORIGINS: COMPARE,
        LEDGER_SIGNING_JWK: JSON.stringify(await newSigningJwk()),
        DEMO_ITEMS: `${SHOP}#echo-mini`,
        SHOP_KEYS: JSON.stringify({ [SHOP]: { keys: [{ kid: "k1", ...publicJwk }] } }),
      },
      { testScheduled: true },
    );
  });
  after(async () => worker?.stop());

  /** Record an offer of the shop with this delivery date. Return { id, ref, statement }. */
  async function recorded(deliveryDate, itemId = "sx-200") {
    const now = Date.now();
    const statement = {
      v: 1, kind: "offer", ref: newRef(), shop: SHOP, item: { id: itemId, title: itemId }, price: { amount_minor: 18900, currency: "EUR" },
      city: "Lviv", delivery_date: deliveryDate, issued_at: new Date(now - MINUTE_MS).toISOString(),
      expires_at: new Date(now + 29 * MINUTE_MS).toISOString(), alternative: null,
    };
    const response = await post(worker.origin, "/ledger/promises", { envelope: await signStatement(statement, jwk, "k1") });
    assert.equal(response.status, 201, await response.clone().text());
    return { id: (await response.json()).id, ref: statement.ref, statement };
  }
  const sign = (ref, changes = {}, key = jwk) =>
    signDelivery({ v: 1, kind: "delivery_report", ref, shop: SHOP, delivered_on: dateOf(Date.now()), source: "shop", reported_at: new Date().toISOString(), ...changes }, key, "k1");
  const send = async (ref, changes, key) => post(worker.origin, "/ledger/deliveries", { report: await sign(ref, changes, key) });
  const promise = async (id) => (await ledgerOf(worker, SHOP)).promises.find((entry) => entry.id === id);

  test("a real promise gets on time or late, apart from its stock outcome, and the first report is final", async () => {
    const today = dateOf(Date.now());
    // The date in UTC-12 did not end yet, and the date in UTC+14 is always a later one.
    const promised = dateOf(Date.now() - 12 * 60 * MINUTE_MS);
    const delivered = dateOf(Date.now() + 14 * 60 * MINUTE_MS);
    const onTime = await recorded(today);
    const late = await recorded(promised);
    const before = await ledgerOf(worker, SHOP);

    const first = await send(onTime.ref);
    assert.equal(first.status, 201, await first.clone().text());
    // Only the server of a shop sends reports, so the answer has no CORS header.
    assert.equal(first.headers.get("access-control-allow-origin"), null);
    const body = await first.json();
    assert.deepEqual({ ...body, seq: 0 }, { id: onTime.id, seq: 0, delivered_on: today, result: "on_time", changed: true });
    assert.equal((await (await send(late.ref, { delivered_on: delivered })).json()).result, "late");

    const second = await send(onTime.ref, { delivered_on: dateOf(Date.now() - 12 * 60 * MINUTE_MS) });
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { ...body, changed: false });

    const answer = await signAnswer({ v: 1, kind: "reservation", ref: late.ref, shop: SHOP, reservation_id: "RSV-1", answered_at: new Date().toISOString() }, jwk, "k1");
    assert.equal((await (await post(worker.origin, "/ledger/answers", { answer })).json()).outcome, "kept");
    const after = await ledgerOf(worker, SHOP);
    assert.deepEqual(after.delivery, { ...before.delivery, on_time: before.delivery.on_time + 1, late: before.delivery.late + 1 });
    assert.deepEqual([after.kept, after.broken], [before.kept + 1, before.broken]);
    assert.equal((await promise(late.id)).outcome, "kept");
    assert.equal((await promise(late.id)).delivery.result, "late");
  });

  test("refuses a wrong source, a day that is not possible, a wrong time and a wrong signature", async () => {
    const real = await recorded(dateOf(Date.now() + DAY_MS));
    const demo = await recorded(dateOf(Date.now() + DAY_MS), "echo-mini");
    const far = dateOf(Date.now() + 5 * DAY_MS);
    const size = (await chainOf(worker)).length;
    const cases = [
      [real.ref, { source: "demo-owner" }, 422, "wrong_source"],
      [demo.ref, { source: "shop" }, 422, "wrong_source"],
      [real.ref, { delivered_on: far }, 422, "bad_delivery_date"],
      [real.ref, { delivered_on: dateOf(Date.now() - 3 * DAY_MS) }, 422, "bad_delivery_date"],
      [demo.ref, { source: "demo-owner", delivered_on: "2020-01-01" }, 422, "bad_delivery_date"],
      [real.ref, { reported_at: new Date(Date.now() + 6 * MINUTE_MS).toISOString() }, 422, "bad_report_time"],
      [real.ref, { reported_at: new Date(Date.now() - 6 * MINUTE_MS).toISOString() }, 422, "bad_report_time"],
      ["ZZZZZZZZ", {}, 404, "promise_not_found"],
    ];
    for (const [ref, changes, status, code] of cases) {
      const response = await send(ref, changes);
      assert.equal(response.status, status, JSON.stringify(changes));
      assert.deepEqual(await response.json(), { error: code });
    }
    assert.deepEqual(await (await send(real.ref, {}, await newSigningJwk())).json(), { error: "bad_signature" });
    const report = await sign(real.ref);
    const forged = await post(worker.origin, "/ledger/deliveries", { report: { ...report, statement: { ...report.statement, delivered_on: "2026-12-01" } } });
    assert.deepEqual(await forged.json(), { error: "bad_signature" });
    assert.equal((await post(worker.origin, "/ledger/deliveries", { change: report })).status, 400);
    assert.equal((await fetch(`${worker.origin}/ledger/deliveries`)).status, 405);
    assert.equal((await chainOf(worker)).length, size);

    // A visitor of the demo shop can choose a day in the future.
    const future = await send(demo.ref, { source: "demo-owner", delivered_on: far });
    assert.equal(future.status, 201);
    assert.equal((await future.json()).result, "late");
  });

  test("a record that the operator added takes no report", async () => {
    const { statement } = await recorded(dateOf(Date.now()));
    const unsigned = JSON.stringify({ ...statement, ref: "DEMDEVAA" });
    await worker.query(`INSERT INTO promises (shop, ref, statement, signature, recorded_at, demo) VALUES ('${SHOP}', 'DEMDEVAA', '${unsigned}', '', '${statement.issued_at}', 1)`);
    const response = await send("DEMDEVAA", { source: "demo-owner" });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "not_a_signed_promise" });
  });

  test("the watchdog leaves a delivered promise, and a later report takes a mark out of the count", async () => {
    // The date in UTC-12. The watchdog runs when this date is over there.
    const past = dateOf(Date.now() - 12 * 60 * MINUTE_MS);
    const over = Date.parse(`${past}T00:00:00Z`) + 36 * 60 * MINUTE_MS;
    // After 12:00 UTC this date is today, and the tests above left promises for today. This run marks them.
    await worker.trigger(over);
    const delivered = await recorded(past);
    const marked = await recorded(past);
    const before = (await ledgerOf(worker, SHOP)).overdue;
    assert.equal((await send(delivered.ref)).status, 201);
    await worker.trigger(over);
    assert.equal((await promise(delivered.id)).outcome, null);
    assert.equal((await promise(marked.id)).outcome, "overdue_unknown");
    assert.equal((await ledgerOf(worker, SHOP)).overdue, before + 1);

    assert.equal((await send(marked.ref, { delivered_on: dateOf(Date.now() + 14 * 60 * MINUTE_MS) })).status, 201);
    assert.equal((await ledgerOf(worker, SHOP)).overdue, before);
    assert.equal((await promise(marked.id)).delivery.result, "late");
  });

  test("reports at the same time give one entry for each promise, and the chain equals the API", async () => {
    const promises = [await recorded(dateOf(Date.now())), await recorded(dateOf(Date.now()))];
    const answers = await Promise.all(promises.flatMap(({ ref }) => [send(ref), send(ref)]));
    assert.deepEqual(answers.map((response) => response.status).sort(), [200, 200, 201, 201]);
    const entries = await chainOf(worker);
    assert.equal((await verifyChain(entries)).ok, true, JSON.stringify(await verifyChain(entries)));
    const replay = replayChain(entries).get(SHOP);
    const api = await ledgerOf(worker, SHOP);
    assert.deepEqual([api.overdue, api.delivery], [replay.overdue, replay.delivery]);
    for (const entry of api.promises) assert.deepEqual(entry.delivery, replay.deliveries.get(entry.id));
  });
});
