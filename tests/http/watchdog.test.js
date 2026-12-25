// HTTP tests for the ledger watchdog (worker/src/watchdog.js).
//
// The Worker runs in "wrangler dev --test-scheduled". trigger(nowMs) runs its scheduled
// handler with scheduledTime = nowMs, so the tests choose the time of each run. A small key
// server in this process plays a signing shop. Each test uses its own shop, so the counts of
// one test do not depend on the other tests. The ledger refuses a promise whose delivery date is
// over, so the offers have a date in 2036, and the runs of the watchdog have a later time.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { replayChain, verifyChain } from "../../shared/ledger-chain.js";
import { signAnswer, signStatement } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const MINUTE_MS = 60_000;
const SEED_FILE = fileURLToPath(new URL("../../worker/seed/demo-outcomes.sql", import.meta.url));
const DEMO_VOLTA = "https://voltaudio-shop.pages.dev";
const VERIFY_SCRIPT = fileURLToPath(new URL("../../scripts/verify-ledger.mjs", import.meta.url));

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

function offerFor(shop, deliveryDate) {
  const now = Date.now();
  return {
    v: 1,
    kind: "offer",
    ref: newRef(),
    shop,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Lviv",
    delivery_date: deliveryDate,
    issued_at: new Date(now - MINUTE_MS).toISOString(),
    expires_at: new Date(now + 29 * MINUTE_MS).toISOString(),
    alternative: null,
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
  const response = await fetch(`${worker.origin}${path}`);
  return response.json();
}

async function allEntries(worker) {
  const entries = [];
  let after = 0;
  for (;;) {
    const body = await getJson(worker, `/ledger/entries?after=${after}&limit=500`);
    entries.push(...body.entries);
    if (body.next === null) return entries;
    after = body.next;
  }
}

function shopLedger(worker, shop) {
  return getJson(worker, `/ledger/promises?shop=${encodeURIComponent(shop)}`);
}

/** Make a test shop on the worker. record(deliveryDate) records one offer and returns its id and statement. */
async function testShop(worker, shops) {
  const shop = await startKeyServer();
  shops.push(shop);
  return {
    origin: shop.origin,
    async record(deliveryDate) {
      const statement = offerFor(shop.origin, deliveryDate);
      const response = await post(worker, "/ledger/promises", { envelope: await signStatement(statement, shop.jwk, "k1") });
      assert.equal(response.status, 201, await response.clone().text());
      return { id: (await response.json()).id, statement };
    },
    answer(statement, fields) {
      return signAnswer({ v: 1, ref: statement.ref, shop: statement.shop, answered_at: new Date().toISOString(), ...fields }, shop.jwk, "k1");
    },
    async promise(id) {
      return (await shopLedger(worker, shop.origin)).promises.find((promise) => promise.id === id);
    },
  };
}

async function assertChainValid(worker) {
  const check = await verifyChain(await allEntries(worker));
  assert.equal(check.ok, true, JSON.stringify(check));
}

describe("the ledger watchdog", () => {
  let worker;
  const shops = [];

  before(async () => {
    worker = await startWorker({ COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true" }, { testScheduled: true });
  });

  after(async () => {
    await worker?.stop();
    for (const shop of shops) await shop.stop();
  });

  test("the ledger shows no watchdog run before the first run", async () => {
    const shop = await testShop(worker, shops);
    const body = await shopLedger(worker, shop.origin);
    assert.deepEqual(body.watchdog, { last_run_at: null, waiting: 0 });
  });

  test("marks a promise whose delivery date passed everywhere", async () => {
    const shop = await testShop(worker, shops);
    const { id } = await shop.record("2036-12-10");
    const result = await worker.trigger(Date.parse("2036-12-11T12:00:00.000Z"));
    assert.equal(result.outcome, "ok");

    const body = await shopLedger(worker, shop.origin);
    const promise = body.promises.find((item) => item.id === id);
    assert.equal(promise.outcome, "overdue_unknown");
    assert.equal(promise.outcome_source, "watchdog");
    assert.equal(body.overdue, 1);
    assert.equal(body.kept, 0);
    assert.equal(body.broken, 0);
    assert.deepEqual(body.watchdog, { last_run_at: "2036-12-11T12:00:00.000Z", waiting: 0 });

    const entries = await allEntries(worker);
    const last = entries.at(-1).body;
    assert.equal(last.type, "outcome");
    assert.equal(last.promise_id, id);
    assert.equal(last.outcome, "overdue_unknown");
    assert.equal(last.source, "watchdog");
    assert.equal(last.evidence_sha256, null);
    assert.equal((await verifyChain(entries)).ok, true);
    assert.equal(replayChain(entries).get(shop.origin).overdue, 1);
  });

  test("does not mark a promise before its date ended in UTC-12", async () => {
    const shop = await testShop(worker, shops);
    const { id } = await shop.record("2036-12-12");
    await worker.trigger(Date.parse("2036-12-13T11:59:59.999Z"));
    assert.equal((await shop.promise(id)).outcome, null);
  });

  test("does not mark a promise with a delivery date in the future", async () => {
    const shop = await testShop(worker, shops);
    const { id } = await shop.record("2037-06-01");
    await worker.trigger(Date.parse("2036-12-20T12:00:00Z"));
    assert.equal((await shop.promise(id)).outcome, null);
  });

  test("a second run at the same time adds no chain entry", async () => {
    const shop = await testShop(worker, shops);
    await shop.record("2036-12-14");
    const time = Date.parse("2036-12-15T13:00:00Z");
    await worker.trigger(time);
    const once = (await allEntries(worker)).length;
    await worker.trigger(time);
    assert.equal((await allEntries(worker)).length, once);
    await assertChainValid(worker);
  });

  test("keeps a signed outcome, and a signed answer replaces the mark of the watchdog", async () => {
    const shop = await testShop(worker, shops);
    const kept = await shop.record("2036-12-16");
    const marked = await shop.record("2036-12-16");
    const reservation = await post(worker, "/ledger/answers", {
      answer: await shop.answer(kept.statement, { kind: "reservation", reservation_id: "RSV-WATCH001" }),
    });
    assert.equal(reservation.status, 200, await reservation.clone().text());

    await worker.trigger(Date.parse("2036-12-17T12:00:00Z"));
    assert.equal((await shop.promise(kept.id)).outcome, "kept");
    assert.equal((await shop.promise(marked.id)).outcome, "overdue_unknown");

    const refusal = await post(worker, "/ledger/answers", {
      answer: await shop.answer(marked.statement, { kind: "reservation_refused", reason: "out_of_stock" }),
    });
    assert.deepEqual(await refusal.json(), { id: marked.id, outcome: "broken", changed: true });
    const body = await shopLedger(worker, shop.origin);
    assert.deepEqual([body.kept, body.broken, body.overdue], [1, 1, 0]);
    await assertChainValid(worker);
  });

  test("does not mark a demo record without an outcome", async () => {
    const statement = { ...offerFor(DEMO_VOLTA, "2036-12-01"), ref: "DEMWATCH1" };
    delete statement.city;
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at, demo) VALUES ('${DEMO_VOLTA}', 'DEMWATCH1', '${JSON.stringify(statement)}', '', '2026-11-30T10:00:00.000Z', 1)`,
    );
    await worker.trigger(Date.parse("2040-01-01T00:00:00Z"));
    const [row] = await worker.query("SELECT outcome FROM promises WHERE ref = 'DEMWATCH1'");
    assert.equal(row.outcome, null);
    await assertChainValid(worker);
  });

  test("keeps the demo records of the operator", async () => {
    await worker.runFile(SEED_FILE);
    const before = await shopLedger(worker, DEMO_VOLTA);
    await worker.trigger(Date.parse("2040-01-01T00:00:00Z"));
    const after = await shopLedger(worker, DEMO_VOLTA);
    assert.deepEqual(after.demo, before.demo);
    assert.deepEqual(
      after.promises.map((promise) => [promise.id, promise.outcome, promise.outcome_source]),
      before.promises.map((promise) => [promise.id, promise.outcome, promise.outcome_source]),
    );
    await assertChainValid(worker);
  });

  test("keeps the chain valid when a record and a run come at the same time", async () => {
    const shop = await testShop(worker, shops);
    await shop.record("2036-12-18");
    await Promise.all([shop.record("2036-12-18"), worker.trigger(Date.parse("2041-01-01T00:00:00Z"))]);
    await assertChainValid(worker);
  });
});

describe("the watchdog batch", () => {
  let worker;
  const shops = [];

  before(async () => {
    worker = await startWorker({ COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true" }, { testScheduled: true });
  });

  after(async () => {
    await worker?.stop();
    for (const shop of shops) await shop.stop();
  });

  test("marks at most 3 promises in one run, the oldest first, and the rest in the next runs", async () => {
    const shop = await testShop(worker, shops);
    const ids = [];
    for (let index = 0; index < 7; index += 1) ids.push((await shop.record("2036-12-01")).id);
    const time = Date.parse("2036-12-10T00:00:00Z");

    await worker.trigger(time);
    let body = await shopLedger(worker, shop.origin);
    assert.equal(body.overdue, 3);
    assert.equal(body.promises.find((promise) => promise.id === ids[2]).outcome, "overdue_unknown");
    assert.equal(body.promises.find((promise) => promise.id === ids[3]).outcome, null);

    await worker.trigger(time);
    await worker.trigger(time);
    body = await shopLedger(worker, shop.origin);
    assert.equal(body.overdue, 7);
    await assertChainValid(worker);
  });

  test("the promises of one shop do not delay the marks of another shop", async () => {
    const [busy, quiet] = [await testShop(worker, shops), await testShop(worker, shops)];
    for (let index = 0; index < 5; index += 1) await busy.record("2036-12-02");
    const { id } = await quiet.record("2036-12-02");
    await worker.trigger(Date.parse("2036-12-10T00:00:00Z"));
    assert.equal((await quiet.promise(id)).outcome, "overdue_unknown");
    assert.equal((await shopLedger(worker, busy.origin)).overdue, 2);
    await worker.trigger(Date.parse("2036-12-10T01:00:00Z"));
    assert.equal((await shopLedger(worker, busy.origin)).overdue, 5);
  });

  test("three shops with many older promises do not delay the mark of a fourth shop", async () => {
    const busy = [];
    for (let index = 0; index < 3; index += 1) busy.push(await testShop(worker, shops));
    for (const shop of busy) for (let index = 0; index < 4; index += 1) await shop.record("2036-12-02");
    const quiet = await testShop(worker, shops);
    const { id } = await quiet.record("2036-12-02");
    for (const hour of ["01", "02"]) await worker.trigger(Date.parse(`2036-12-10T${hour}:00:00Z`));
    assert.equal((await quiet.promise(id)).outcome, "overdue_unknown");
    for (const hour of ["03", "04", "05"]) await worker.trigger(Date.parse(`2036-12-10T${hour}:00:00Z`));
    for (const shop of busy) assert.equal((await shopLedger(worker, shop.origin)).overdue, 4);
  });

  test("three shops that answer each mark do not delay the mark of a fourth shop", async () => {
    const busy = [];
    for (let index = 0; index < 3; index += 1) busy.push({ shop: await testShop(worker, shops), records: [] });
    for (const { shop, records } of busy) for (let index = 0; index < 4; index += 1) records.push(await shop.record("2036-12-02"));
    const quiet = await testShop(worker, shops);
    const { id } = await quiet.record("2036-12-02");
    for (const hour of ["01", "02"]) {
      await worker.trigger(Date.parse(`2036-12-10T${hour}:00:00Z`));
      for (const { shop, records } of busy) {
        for (const record of records) {
          if ((await shop.promise(record.id)).outcome !== "overdue_unknown") continue;
          const answer = await shop.answer(record.statement, { kind: "reservation_refused", reason: "out_of_stock" });
          assert.equal((await post(worker, "/ledger/answers", { answer })).status, 200);
        }
      }
    }
    assert.equal((await quiet.promise(id)).outcome, "overdue_unknown");
    for (const hour of ["03", "04", "05", "06"]) await worker.trigger(Date.parse(`2036-12-10T${hour}:00:00Z`));
  });

  test("the ledger says how many promises of the shop wait for a mark", async () => {
    const shop = await testShop(worker, shops);
    const ids = [];
    for (let index = 0; index < 3; index += 1) ids.push((await shop.record("2036-12-02")).id);
    assert.equal((await shopLedger(worker, shop.origin)).watchdog.waiting, 0);
    // Time passes: the delivery dates of two promises are over now.
    await worker.query(`UPDATE promises SET statement = json_set(statement, '$.delivery_date', '2026-12-01') WHERE id IN (${ids[0]}, ${ids[1]})`);
    assert.equal((await shopLedger(worker, shop.origin)).watchdog.waiting, 2);
    await worker.trigger(Date.parse("2026-12-10T00:00:00Z"));
    const body = await shopLedger(worker, shop.origin);
    assert.deepEqual([body.watchdog.waiting, body.overdue], [0, 2]);
  });

  // The same gap as a deploy of the Worker before "wrangler d1 migrations apply" adds 0004.
  test("without the table watchdog_runs, the ledger still answers and the run still marks", async () => {
    const shop = await testShop(worker, shops);
    const { id } = await shop.record("2036-12-01");
    await worker.query("DROP TABLE watchdog_runs");
    const response = await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(shop.origin)}`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).watchdog, { last_run_at: null, waiting: 0 });
    const result = await worker.trigger(Date.parse("2036-12-10T00:00:00Z"));
    assert.equal(result.outcome, "ok");
    assert.equal((await shop.promise(id)).outcome, "overdue_unknown");
  });
});

describe("the watchdog without the database tables", () => {
  let worker;

  before(async () => {
    worker = await startWorker({ COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true" }, { migrate: false, testScheduled: true });
  });

  after(async () => {
    await worker?.stop();
  });

  test("ends the run without an exception, and the Worker still answers", async () => {
    // A handler that throws gives the outcome "exception" on the local scheduled route.
    const result = await worker.trigger(Date.parse("2036-12-20T00:00:00Z"));
    assert.equal(result.outcome, "ok");
    const response = await fetch(`${worker.origin}/not-a-route`);
    assert.equal(response.status, 404);
  });

  test("a run that fails does not write the time of the last run", async () => {
    // Only the table watchdog_runs exists: the SELECT on promises fails.
    await worker.query("CREATE TABLE watchdog_runs (id INTEGER PRIMARY KEY CHECK (id = 1), last_run_at TEXT NOT NULL, last_marked INTEGER NOT NULL)");
    const result = await worker.trigger(Date.parse("2036-12-20T00:00:00Z"));
    assert.equal(result.outcome, "ok");
    assert.deepEqual(await worker.query("SELECT * FROM watchdog_runs"), []);
  });
});

describe("scripts/verify-ledger.mjs after a watchdog mark", () => {
  let worker;
  let dir;
  const shops = [];

  before(async () => {
    const ledgerJwk = await newSigningJwk();
    worker = await startWorker(
      { COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true", LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk) },
      { testScheduled: true },
    );
    dir = await mkdtemp(path.join(os.tmpdir(), "watchdog-verify-"));
    await writeFile(path.join(dir, "ledger-key.json"), JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] }));
  });

  after(async () => {
    await worker?.stop();
    for (const shop of shops) await shop.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("the script checks a ledger with a watchdog mark and gives OK", async () => {
    const shop = await testShop(worker, shops);
    const { id } = await shop.record("2036-12-01");
    await shop.record("2037-06-01");
    await worker.trigger(Date.parse("2036-12-10T00:00:00Z"));
    assert.equal((await shop.promise(id)).outcome, "overdue_unknown");

    const result = await new Promise((resolve) => {
      execFile(process.execPath, [VERIFY_SCRIPT, worker.origin, "--key", path.join(dir, "ledger-key.json")], (error, stdout, stderr) => {
        resolve({ code: error ? error.code : 0, stdout, stderr, last: stdout.trim().split("\n").at(-1) });
      });
    });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.last, /^OK: 3 entries, head [0-9a-f]{64}$/);
  });
});
