// Unit tests for the rule that decides if a new outcome replaces the current outcome of a
// promise (replaces in worker/src/ledger-chain-store.js).

import assert from "node:assert/strict";
import { test } from "node:test";
import { replaces } from "../../worker/src/ledger-chain-store.js";

const signedRow = { signature: "sig", demo: 0, outcome: null, outcome_source: null, outcome_at: null };
const demoItemRow = { ...signedRow, demo: 1 };
const seededRow = { signature: "", demo: 1, outcome: "kept", outcome_source: "demo", outcome_at: null };
const at = "2026-12-18T10:05:00.000Z";

test("a seeded row without a signature takes no new outcome", () => {
  assert.equal(replaces(seededRow, { outcome: "broken", source: "signed_answer", at }), false);
  assert.equal(replaces({ ...seededRow, outcome: null }, { outcome: "kept", source: "signed_answer", at }), false);
});

test("a demo item takes a signed outcome, but no watchdog outcome", () => {
  assert.equal(replaces(demoItemRow, { outcome: "kept", source: "signed_answer", at }), true);
  assert.equal(replaces(demoItemRow, { outcome: "overdue_unknown", source: "watchdog", at: null }), false);
});

test("the watchdog sets an outcome only where there is none", () => {
  assert.equal(replaces(signedRow, { outcome: "overdue_unknown", source: "watchdog", at: null }), true);
  assert.equal(replaces({ ...signedRow, outcome: "kept", outcome_source: "signed_answer", outcome_at: at }, { outcome: "overdue_unknown", source: "watchdog", at: null }), false);
});

test("a signed answer replaces a watchdog outcome, and a signed broken is final", () => {
  const overdue = { ...signedRow, outcome: "overdue_unknown", outcome_source: "watchdog" };
  assert.equal(replaces(overdue, { outcome: "kept", source: "signed_answer", at }), true);
  const broken = { ...signedRow, outcome: "broken", outcome_source: "signed_answer", outcome_at: at };
  assert.equal(replaces(broken, { outcome: "kept", source: "signed_answer", at: "2026-12-18T10:00:00.000Z" }), false);
  const kept = { ...signedRow, outcome: "kept", outcome_source: "signed_answer", outcome_at: at };
  assert.equal(replaces(kept, { outcome: "broken", source: "signed_answer", at: "2026-12-18T10:00:00.000Z" }), true);
  assert.equal(replaces(kept, { outcome: "broken", source: "signed_answer", at: "2026-12-18T10:09:00.000Z" }), false);
});

test("the watchdog does not mark a promise whose delivery the shop reported", () => {
  const delivered = { ...signedRow, delivered_on: "2026-12-20" };
  assert.equal(replaces(delivered, { outcome: "overdue_unknown", source: "watchdog", at: null }), false);
  assert.equal(replaces(delivered, { outcome: "kept", source: "signed_answer", at }), true);
});
