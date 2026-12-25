// The promise record of each shop, from the entries of the hash chain.

import { test } from "node:test";
import assert from "node:assert/strict";
import { promiseRecords } from "../../shared/promise-record.js";

const VOLTA = "https://volta.example";
const NORTH = "https://north.example";
const HASH = "a".repeat(64);

const promise = (id, shop, changes = {}) => ({
  body: {
    type: "promise", promise_id: id, shop, item: { id: "h3", title: "Halo H3" }, price: { amount_minor: 14900, currency: "EUR" },
    delivery_date: "2026-12-19", issued_at: `2026-12-1${id}T07:00:00.000Z`, demo: false, signed_sha256: HASH, ...changes,
  },
});
const outcome = (id, value) => ({ body: { type: "outcome", promise_id: id, outcome: value } });
const delivery = (id, day) => ({ body: { type: "delivery", promise_id: id, delivered_on: day } });

test("each promise has its last outcome, and signed, demo and example records are counted apart", () => {
  const records = promiseRecords([
    promise(5, VOLTA), promise(1, VOLTA), promise(2, VOLTA, { demo: true }), promise(3, VOLTA, { demo: true, signed_sha256: null }), promise(4, NORTH),
    outcome(5, "kept"), outcome(5, "broken"), outcome(2, "kept"), outcome(3, "broken"), outcome(4, "overdue_unknown"),
    { body: { type: "demo_stock_change", shop: VOLTA } },
  ]);
  assert.deepEqual(records.map(({ shop }) => shop), [VOLTA, NORTH]);
  assert.deepEqual(records[0].promises.map(({ id, outcome: value, origin }) => [id, value, origin]), [
    [1, "open", "signed"], [2, "kept", "demo-signed"], [3, "broken", "example"], [5, "broken", "signed"],
  ]);
  assert.deepEqual(records[0].counts, {
    signed: { kept: 0, broken: 1, unknown: 0, open: 1 },
    "demo-signed": { kept: 1, broken: 0, unknown: 0, open: 0 },
    example: { kept: 0, broken: 1, unknown: 0, open: 0 },
  });
  assert.deepEqual(records[1].counts, { signed: { kept: 0, broken: 0, unknown: 1, open: 0 } });
});

test("a reported delivery is on time or late, and it ends the mark of the watchdog", () => {
  const [{ promises }] = promiseRecords([promise(1, VOLTA), promise(2, VOLTA), outcome(1, "overdue_unknown"), delivery(1, "2026-12-21"), delivery(2, "2026-12-19")]);
  assert.deepEqual(promises.map(({ outcome: value, delivery: report }) => [value, report]), [
    ["open", { on: "2026-12-21", result: "late" }],
    ["open", { on: "2026-12-19", result: "on_time" }],
  ]);
});

test("an empty ledger has no records", () => {
  assert.deepEqual(promiseRecords([]), []);
});
