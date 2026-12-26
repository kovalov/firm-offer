// The stored keys of the shops (worker/src/shop-key-store.js), on SQLite with the real migration.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { handleLedger } from "../../worker/src/ledger.js";
import { KEY_INTERVAL_MS, storedKeys } from "../../worker/src/shop-key-store.js";

const SCHEMA = readFileSync(new URL("../../worker/migrations/0007_shop_keys.sql", import.meta.url), "utf8");
const SHOP = "https://shop.example";
const START = Date.parse("2026-12-22T10:00:00Z");
const jwks = (...kids) => ({ keys: kids.map((kid) => ({ kid })) });

/** Give a SQLite database the part of the D1 interface that storedKeys uses. */
function fakeEnv(schema) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(schema);
  const prepare = (sql) => ({
    bind: (...values) => {
      const named = Object.fromEntries(values.map((value, index) => [`?${index + 1}`, value]));
      return { first: async () => sqlite.prepare(sql).get(named) ?? null, run: async () => sqlite.prepare(sql).run(named) };
    },
  });
  return { DB: { prepare } };
}

const get = (env, request, now, kid = "k1", shop = SHOP) => storedKeys(env, { shop, kid, request, requestMs: 5_000, now });
const noRequest = async () => assert.fail("a key request");

test("two reports at the same time send one key request, and each shop has its own", async () => {
  const env = fakeEnv(SCHEMA);
  let count = 0;
  const request = async () => ((count += 1), jwks("k1"));
  const results = await Promise.all([get(env, request, START), get(env, request, START)]);
  assert.equal(count, 1);
  assert.deepEqual(results[0], { keys: jwks("k1"), wait: null });
  await get(env, request, START, "k1", "https://other.example");
  assert.equal(count, 2);
  assert.deepEqual(await get(env, noRequest, START + KEY_INTERVAL_MS - 1), { keys: jwks("k1"), wait: null });
  await get(env, request, START + KEY_INTERVAL_MS);
  assert.equal(count, 3);
});

test("a key that the last answer did not have waits for the rest of the minute", async () => {
  const env = fakeEnv(SCHEMA);
  await get(env, async () => jwks("k1"), START);
  assert.deepEqual(await get(env, noRequest, START + 20_000, "k2"), { keys: null, wait: 40 });
});

test("after a failed key request the next one waits for the rest of the minute", async () => {
  const env = fakeEnv(SCHEMA);
  assert.deepEqual(await get(env, async () => null, START), { keys: null, wait: null });
  assert.deepEqual(await get(env, noRequest, START + 20_000), { keys: null, wait: 40 });
  assert.deepEqual(await get(env, noRequest, START + 20_500), { keys: null, wait: 40 });
  assert.deepEqual(await get(env, noRequest, START + KEY_INTERVAL_MS - 1), { keys: null, wait: 1 });
});

test("a store that does not take the answer does not stop the report", async () => {
  const env = fakeEnv(SCHEMA);
  const { prepare } = env.DB;
  env.DB.prepare = (sql) => (sql.startsWith("UPDATE") ? { bind: () => ({ run: async () => Promise.reject(new Error("no write")) }) } : prepare(sql));
  assert.deepEqual(await get(env, async () => jwks("k1"), START), { keys: jwks("k1"), wait: null });
});

// On Cloudflare only work given to waitUntil goes on after the sender closes the connection. No
// local server shows it, so this test looks at what the route registers.
test("the key request of a report is registered with waitUntil before the shop answers", async (t) => {
  const env = fakeEnv(`${SCHEMA}
    CREATE TABLE promises (id INTEGER PRIMARY KEY, shop TEXT, ref TEXT, statement TEXT, signature TEXT, demo INTEGER);
    INSERT INTO promises VALUES (1, '${SHOP}', '7KQ2MXRA', '{}', 'sig', 0);`);
  let answer;
  const asked = new Promise((resolve) => {
    t.mock.method(globalThis, "fetch", () => new Promise((reply) => { answer = () => reply(Response.json(jwks("k1"))); resolve(); }));
  });
  const registered = [];
  const report = { statement: { shop: SHOP, ref: "7KQ2MXRA" }, signature: "A".repeat(86), kid: "k1" };
  const request = new Request("https://firm-offer.example/ledger/deliveries", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ report }),
  });
  const response = handleLedger(request, env, { waitUntil: (promise) => registered.push(promise) });
  await Promise.race([asked, response]);
  assert.equal(registered.length, 1);
  answer();
  assert.deepEqual(await registered[0], { keys: jwks("k1"), wait: null });
  assert.equal((await response).status, 422);
});

test("a key request that never ended does not stop the next one for a minute", async () => {
  const env = fakeEnv(SCHEMA);
  void get(env, () => new Promise(() => {}), START);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await get(env, noRequest, START + 2_000), { keys: null, wait: 4 });
  assert.deepEqual(await get(env, noRequest, START + 5_999), { keys: null, wait: 1 });
  assert.deepEqual(await get(env, async () => jwks("k1"), START + 6_000), { keys: jwks("k1"), wait: null });
});

test("a slow answer does not replace the answer of a later key request", async () => {
  const env = fakeEnv(SCHEMA);
  let open;
  const slow = get(env, () => new Promise((resolve) => (open = resolve)), START);
  while (!open) await new Promise((resolve) => setImmediate(resolve));
  await get(env, async () => jwks("k2"), START + KEY_INTERVAL_MS);
  open(jwks("k1"));
  await slow;
  assert.deepEqual(await get(env, noRequest, START + KEY_INTERVAL_MS + 1, "k2"), { keys: jwks("k2"), wait: null });
});

test("a database without the table does not stop the reports", async () => {
  assert.deepEqual(await get(fakeEnv(""), async () => jwks("k1"), START), { keys: jwks("k1"), wait: null });
});
