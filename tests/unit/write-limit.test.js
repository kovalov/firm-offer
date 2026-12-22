// The write limit for one visitor (shared/write-limit.js), on SQLite with the two real schemas.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { countWrite } from "../../shared/write-limit.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** Give a SQLite database the part of the D1 interface that countWrite uses. */
function fakeEnv(schema, vars = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(schema);
  const DB = {
    prepare: (sql) => ({
      bind: (...values) => {
        const named = Object.fromEntries(values.map((value, index) => [`?${index + 1}`, value]));
        return { first: async () => sqlite.prepare(sql).get(named) ?? null, run: async () => sqlite.prepare(sql).run(named) };
      },
    }),
  };
  return { sqlite, env: { DB, ...vars } };
}

const from = (ip) => new Request("https://shop.example/api/offers", { method: "POST", headers: ip ? { "CF-Connecting-IP": ip } : {} });
const at = (time) => new Date(`2026-12-22T${time}Z`);
const VARS = { VISITOR_WRITES_PER_MINUTE: "3", VISITOR_WRITES_PER_DAY: "5" };

for (const file of ["shop-server/schema.sql", "worker/migrations/0006_visitor_writes.sql"]) {
  describe(`the write limit on ${file}`, () => {
    test("over the limit of a minute the visitor waits for the next minute", async () => {
      const { env } = fakeEnv(read(file), VARS);
      const send = (time, ip = "203.0.113.9", action = "offers") => countWrite(env, from(ip), action, at(time));
      for (let i = 0; i < 3; i += 1) assert.equal(await send("10:00:20"), null);
      assert.equal(await send("10:00:20"), 40);
      assert.equal(await send("10:00:59.500"), 1);
      // Another visitor and another action have their own counts.
      assert.equal(await send("10:00:30", "203.0.113.10"), null);
      assert.equal(await send("10:00:30", "203.0.113.9", "offer-options"), null);
      assert.equal(await send("10:01:00"), null);
    });

    test("over the limit of a day the visitor waits until 00:00 UTC, and refused writes do not count", async () => {
      const { env, sqlite } = fakeEnv(read(file), VARS);
      const send = (now) => countWrite(env, from("203.0.113.9"), "offers", now);
      for (let i = 0; i < 9; i += 1) await send(at("10:00:00"));
      assert.equal(sqlite.prepare("SELECT day_count FROM visitor_writes").get().day_count, 3);
      assert.equal(await send(at("10:01:00")), null);
      assert.equal(await send(at("10:02:00")), null);
      assert.equal(await send(at("23:00:00")), 3600);
      // The next day starts again and removes the row of the day before.
      assert.equal(await send(new Date("2026-12-23T00:00:00Z")), null);
      assert.deepEqual(sqlite.prepare("SELECT day FROM visitor_writes").all().map((row) => row.day), ["2026-12-23"]);
    });

    test("writes at the same time do not go over the limit, and no address is stored", async () => {
      const { env, sqlite } = fakeEnv(read(file), VARS);
      const waits = await Promise.all(Array.from({ length: 10 }, () => countWrite(env, from("203.0.113.9"), "offers", at("10:00:00"))));
      assert.equal(waits.filter((wait) => wait === null).length, 3);
      assert.doesNotMatch(JSON.stringify(sqlite.prepare("SELECT * FROM visitor_writes").all()), /203\.0\.113/);
    });
  });
}

test("the addresses of one IPv6 /64 network are one visitor", async () => {
  const { env } = fakeEnv(read("shop-server/schema.sql"), { ...VARS, VISITOR_WRITES_PER_MINUTE: "1" });
  assert.equal(await countWrite(env, from("2001:db8:1:2::1"), "offers", at("10:00:00")), null);
  assert.equal(await countWrite(env, from("2001:db8:1:2:abcd::9"), "offers", at("10:00:00")), 60);
});

test("the default limits allow 30 writes a minute and 300 a day", async () => {
  const { env } = fakeEnv(read("shop-server/schema.sql"));
  let allowed = 0;
  for (let minute = 10; minute < 25; minute += 1) {
    for (let i = 0; i < 31; i += 1) {
      if ((await countWrite(env, from("203.0.113.9"), "offers", at(`10:${minute}:00`))) === null) allowed += 1;
    }
    assert.equal(allowed, Math.min(300, (minute - 9) * 30));
  }
});

test("a database without the table does not stop the write", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env } = fakeEnv("");
  assert.equal(await countWrite(env, from("203.0.113.9"), "offers", at("10:00:00")), null);
});
