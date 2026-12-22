// Unit tests for the store of signed answers that the ledger does not have yet
// (sites/compare/src/waiting-answers.js).

import assert from "node:assert/strict";
import { test } from "node:test";
import { canRecord, offerKey, openWaitingAnswers } from "../../sites/compare/src/waiting-answers.js";

const SHOP = "https://shop.example";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function fakeStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

// The offer expires at "expires"; the shop answered 10 minutes before that.
function entry(ref, { expires = Date.now() + 20 * MINUTE_MS, answer = {} } = {}) {
  return {
    shopName: "Test shop",
    envelope: {
      statement: {
        v: 1, kind: "offer", ref, shop: SHOP, item: { id: "h3", title: "Halo H3" }, price: { amount_minor: 14900, currency: "EUR" },
        city: "Kyiv", delivery_date: "2026-12-24", issued_at: new Date(expires - 30 * MINUTE_MS).toISOString(),
        expires_at: new Date(expires).toISOString(), alternative: null,
      },
      signature: "offer-signature", kid: "k1",
    },
    answer: {
      statement: {
        v: 1, kind: "reservation", ref, shop: SHOP, reservation_id: "RSV-1", answered_at: new Date(expires - 10 * MINUTE_MS).toISOString(), ...answer,
      },
      signature: "answer-signature", kid: "k1",
    },
  };
}

test("an answer is there again after a reload, and is gone after remove", () => {
  const storage = fakeStorage();
  const saved = entry("AAAA1111");
  openWaitingAnswers(() => storage).add(saved);
  const reloaded = openWaitingAnswers(() => storage);
  assert.deepEqual(reloaded.entries(), [saved]);
  const key = offerKey(SHOP, "AAAA1111");
  assert.equal(reloaded.has(key), true);
  reloaded.remove(key);
  assert.equal(storage.values.size, 0);
  assert.deepEqual(openWaitingAnswers(() => storage).entries(), []);
});

test("an expired offer waits for 24 hours when the shop answered in time", () => {
  const expires = Date.now();
  const waiting = entry("AAAA1111", { expires });
  assert.equal(canRecord(waiting, expires + 23 * HOUR_MS), true);
  assert.equal(canRecord(waiting, expires + 24 * HOUR_MS), false);
  const late = entry("AAAA1111", { expires, answer: { answered_at: new Date(expires).toISOString() } });
  assert.equal(canRecord(late, expires - 1), true);
  assert.equal(canRecord(late, expires), false);
});

test("a duplicate refusal waits only while the offer is valid", () => {
  const expires = Date.now();
  const { answer } = entry("AAAA1111", { expires });
  const { reservation_id, ...statement } = answer.statement;
  const duplicate = { ...entry("AAAA1111", { expires }), answer: { ...answer, statement: { ...statement, kind: "reservation_refused", reason: "duplicate" } } };
  assert.equal(canRecord(duplicate, expires - 1), true);
  assert.equal(canRecord(duplicate, expires), false);
});

test("entries that the ledger would refuse leave the storage", () => {
  const storage = fakeStorage();
  const store = openWaitingAnswers(() => storage);
  store.add(entry("AAAA1111"));
  assert.deepEqual(store.entries(Date.now() + 25 * HOUR_MS), []);
  assert.equal(storage.values.size, 0);
});

test("data in the storage that is not an entry is ignored", () => {
  const good = entry("AAAA1111");
  const otherRef = { ...good, answer: entry("BBBB2222").answer };
  for (const [text, count] of [
    ["not json", 0], ["{}", 0], ["null", 0],
    [JSON.stringify([null, 1, {}, { shopName: "x", envelope: {}, answer: {} }, otherRef, good]), 1],
  ]) {
    const storage = fakeStorage();
    storage.getItem = () => text;
    assert.equal(openWaitingAnswers(() => storage).entries().length, count, text);
  }
});

test("without a storage the answers wait in memory", () => {
  const store = openWaitingAnswers(() => {
    throw new Error("The browser refused the storage.");
  });
  store.add(entry("AAAA1111"));
  assert.equal(store.entries().length, 1);
});
