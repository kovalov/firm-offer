// The indexes of shop-server/schema.sql serve the queries of shop-server/handlers.js. SQLite uses
// an index on an expression only when the query has the same expression, so a small change of a
// query can make it read all offers again.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const handlers = read("shop-server/handlers.js");

function plan(sql) {
  const db = new DatabaseSync(":memory:");
  db.exec(read("shop-server/schema.sql"));
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail).join("\n");
}

/** Return the first part of the handlers' source that the pattern finds. */
function source(pattern) {
  const match = handlers.match(pattern);
  assert.ok(match, `shop-server/handlers.js has no ${pattern}`);
  return match[1];
}

test("the held units of an item are counted without a scan of offers or reservations", () => {
  const held = source(/const HELD_UNITS = `([\s\S]*?)`;/);
  assert.doesNotMatch(plan(`SELECT ${held} FROM items WHERE id = ?2`), /SCAN/);
});

test("a set of delivery options is found with an index", () => {
  assert.match(plan(source(/"(SELECT envelope FROM offers WHERE json_extract[^"]*)"/)), /USING INDEX offers_set/);
});

test("old offers are found with an index", () => {
  const detail = plan(source(/const REMOVE_OLD_OFFERS = `([\s\S]*?)`;/));
  assert.match(detail, /USING INDEX offers_time/);
  assert.doesNotMatch(detail, /SCAN/);
});
