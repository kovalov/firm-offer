// Unit tests for the hash chain rule of the promise ledger (shared/ledger-chain.js).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import * as fc from "fast-check";
import { canonicalJson } from "../../shared/canonical-json.js";
import {
  GENESIS,
  entryHash,
  envelopeSha256,
  replayChain,
  signCheckpoint,
  signedSha256,
  verifyChain,
  verifyCheckpoint,
} from "../../shared/ledger-chain.js";
import { replaces } from "../../worker/src/ledger-chain-store.js";

const VOLTA = "https://voltaudio-shop.pages.dev";
const NORTH = "https://northbeam-electronics.pages.dev";

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function promiseBody(seq, promiseId, shop = VOLTA, demo = false) {
  return {
    type: "promise",
    seq,
    promise_id: promiseId,
    shop,
    demo,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    delivery_date: "2026-12-20",
    issued_at: "2026-12-18T10:00:00.000Z",
    expires_at: "2026-12-18T10:30:00.000Z",
    recorded_at: "2026-12-18T10:01:00.000Z",
    signed_sha256: demo ? null : "a".repeat(64),
  };
}

function outcomeBody(seq, promiseId, outcome, shop = VOLTA, source = "signed_answer") {
  return {
    type: "outcome",
    seq,
    promise_id: promiseId,
    shop,
    outcome,
    source,
    answered_at: source === "demo" ? null : "2026-12-18T10:05:00.000Z",
    evidence_sha256: source === "demo" ? null : "b".repeat(64),
    recorded_at: "2026-12-18T10:45:00.000Z",
  };
}

async function chain(bodies) {
  const entries = [];
  let prev = GENESIS;
  for (const body of bodies) {
    const hash = await entryHash(prev, body);
    entries.push({ seq: body.seq, hash, body });
    prev = hash;
  }
  return entries;
}

function sample() {
  return [
    promiseBody(1, 1, VOLTA, true),
    outcomeBody(2, 1, "kept", VOLTA, "demo"),
    promiseBody(3, 2),
    outcomeBody(4, 2, "broken"),
    promiseBody(5, 3, NORTH),
  ];
}

test("GENESIS is 64 zeros", () => {
  assert.equal(GENESIS, "0".repeat(64));
});

test("entryHash is SHA-256 of prev, a new line and the canonical body", async () => {
  const body = { b: [1, 2], a: "x" };
  assert.equal(await entryHash(GENESIS, body), sha256(`${GENESIS}\n${canonicalJson(body)}`));
});

test("signedSha256 includes the signature and is null without one", async () => {
  const statement = { ref: "7KQ2MXRA", city: "Kyiv" };
  assert.equal(await signedSha256("sig", statement), sha256(`sig\n${canonicalJson(statement)}`));
  assert.equal(await signedSha256("", statement), null);
  assert.equal(await signedSha256(null, statement), null);
});

test("envelopeSha256 hashes the canonical envelope", async () => {
  const envelope = { statement: { a: 1 }, signature: "s", kid: "k1" };
  assert.equal(await envelopeSha256(envelope), sha256(canonicalJson(envelope)));
});

test("verifyChain accepts a correct chain and gives its size and head", async () => {
  const entries = await chain(sample());
  assert.deepEqual(await verifyChain(entries), { ok: true, size: 5, head: entries[4].hash });
  assert.deepEqual(await verifyChain([]), { ok: true, size: 0, head: GENESIS });
});

test("verifyChain finds a gap, a wrong seq in the body and an outcome before its promise", async () => {
  const entries = await chain(sample());
  assert.deepEqual(await verifyChain([entries[0], entries[2]]), { ok: false, seq: 3, reason: "gap" });

  const wrongSeq = await chain([promiseBody(1, 1), promiseBody(5, 2)]);
  wrongSeq[1].seq = 2;
  assert.deepEqual(await verifyChain(wrongSeq), { ok: false, seq: 2, reason: "seq_mismatch" });

  const early = await chain([promiseBody(1, 1), outcomeBody(2, 9, "kept")]);
  assert.deepEqual(await verifyChain(early), { ok: false, seq: 2, reason: "outcome_before_promise" });
});

test("verifyChain refuses an outcome that does not match its promise", async () => {
  const otherShop = await chain([promiseBody(1, 1), outcomeBody(2, 1, "kept", NORTH)]);
  assert.deepEqual(await verifyChain(otherShop), { ok: false, seq: 2, reason: "outcome_mismatch" });
  const demoOnSigned = await chain([promiseBody(1, 1), outcomeBody(2, 1, "kept", VOLTA, "demo")]);
  assert.deepEqual(await verifyChain(demoOnSigned), { ok: false, seq: 2, reason: "outcome_mismatch" });
  const signedOnDemo = await chain([promiseBody(1, 1, VOLTA, true), outcomeBody(2, 1, "kept")]);
  assert.deepEqual(await verifyChain(signedOnDemo), { ok: false, seq: 2, reason: "outcome_mismatch" });
  const noEvidence = await chain([promiseBody(1, 1), { ...outcomeBody(2, 1, "kept"), evidence_sha256: null }]);
  assert.deepEqual(await verifyChain(noEvidence), { ok: false, seq: 2, reason: "outcome_mismatch" });
  const watchdog = await chain([promiseBody(1, 1), { ...outcomeBody(2, 1, "overdue_unknown", VOLTA, "watchdog"), evidence_sha256: null }]);
  assert.equal((await verifyChain(watchdog)).ok, true);
});

test("verifyChain refuses an outcome that the rules of the ledger do not allow", async () => {
  const at = (seq, outcome, time) => ({ ...outcomeBody(seq, 1, outcome), answered_at: `2026-12-18T10:${time}:00.000Z` });
  const mark = (seq) => ({ ...outcomeBody(seq, 1, "overdue_unknown", VOLTA, "watchdog"), answered_at: null, evidence_sha256: null });
  const signed = promiseBody(1, 1);
  const refused = [
    ["a kept after a signed broken", [signed, at(2, "broken", "05"), at(3, "kept", "04")], 3],
    ["a second broken", [signed, at(2, "broken", "05"), at(3, "broken", "04")], 3],
    ["a mark after a signed broken", [signed, at(2, "broken", "05"), mark(3)], 3],
    ["a mark after a signed kept", [signed, at(2, "kept", "05"), mark(3)], 3],
    ["a second mark", [signed, mark(2), mark(3)], 3],
    ["a broken with a later time after a kept", [signed, at(2, "kept", "05"), at(3, "broken", "06")], 3],
    ["a broken with the same time as the kept", [signed, at(2, "kept", "05"), at(3, "broken", "05")], 3],
    ["an answer at the end of the offer", [signed, at(2, "kept", "30")], 2],
    ["an answer without a time", [signed, { ...at(2, "kept", "05"), answered_at: null }], 2],
    ["an unknown word", [signed, at(2, "returned", "05")], 2],
    ["overdue_unknown from a signed answer", [signed, at(2, "overdue_unknown", "05")], 2],
    ["kept from the watchdog", [signed, { ...mark(2), outcome: "kept" }], 2],
    ["a second outcome of a record of the operator", [promiseBody(1, 1, VOLTA, true), outcomeBody(2, 1, "broken", VOLTA, "demo"), outcomeBody(3, 1, "kept", VOLTA, "demo")], 3],
  ];
  const results = [];
  for (const [name, bodies] of refused) results.push([name, await verifyChain(await chain(bodies))]);
  assert.deepEqual(results, refused.map(([name, , seq]) => [name, { ok: false, seq, reason: "outcome_not_allowed" }]));
  const allowed = [
    ["a signed answer after a mark", [signed, mark(2), at(3, "kept", "05")]],
    ["a broken with an earlier time after a kept", [signed, at(2, "kept", "05"), at(3, "broken", "04")]],
    ["the same after a mark", [signed, mark(2), at(3, "kept", "05"), at(4, "broken", "04")]],
  ];
  for (const [name, bodies] of allowed) assert.equal((await verifyChain(await chain(bodies))).ok, true, name);
});

test("verifyChain refuses an answer with a time more than 5 minutes after its record", async () => {
  for (const [answeredAt, ok] of [["2026-12-18T10:20:00.000Z", true], ["2026-12-18T10:20:00.001Z", false]]) {
    const answer = { ...outcomeBody(2, 1, "kept"), answered_at: answeredAt, recorded_at: "2026-12-18T10:15:00.000Z" };
    const result = await verifyChain(await chain([promiseBody(1, 1), answer]));
    assert.deepEqual([result.ok, result.reason], ok ? [true, undefined] : [false, "outcome_not_allowed"], answeredAt);
  }
});

// The Worker decides with replaces() which outcome it writes. Both rules must agree.
test("property: verifyChain accepts each outcome that the Worker writes and refuses each one that it does not", async () => {
  const EXPIRES_MINUTE = 30;
  const attempt = fc.oneof(
    fc.record({ source: fc.constant("signed_answer"), outcome: fc.constantFrom("kept", "broken"), minute: fc.integer({ min: 0, max: 40 }) }),
    fc.constant({ source: "watchdog", outcome: "overdue_unknown", minute: null }),
  );
  await fc.assert(
    fc.asyncProperty(fc.constantFrom("shop", "demo item", "operator"), fc.array(attempt, { maxLength: 8 }), async (kind, attempts) => {
      const promise = promiseBody(1, 1, VOLTA, kind !== "shop");
      if (kind === "demo item") promise.signed_sha256 = "a".repeat(64);
      const row = { signature: kind === "operator" ? "" : "s", demo: kind === "shop" ? 0 : 1, outcome: null, outcome_source: null, outcome_at: null, delivered_on: null };
      const bodies = [promise];
      if (kind === "operator") {
        bodies.push(outcomeBody(2, 1, "kept", VOLTA, "demo"));
        Object.assign(row, { outcome: "kept", outcome_source: "demo" });
      }
      for (const { source, outcome, minute } of attempts) {
        const at = minute === null ? null : `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`;
        const body = { ...outcomeBody(bodies.length + 1, 1, outcome, VOLTA, source), answered_at: at, evidence_sha256: at && "b".repeat(64) };
        // outcomeFor in worker/src/ledger.js gives no outcome for an answer at or after expires_at.
        const inTime = minute === null || minute < EXPIRES_MINUTE;
        const written = inTime && replaces(row, { outcome, source, at });
        assert.equal((await verifyChain(await chain([...bodies, body]))).ok, written, JSON.stringify([kind, bodies.slice(1), body]));
        if (!written) continue;
        bodies.push(body);
        Object.assign(row, { outcome, outcome_source: source, outcome_at: at });
      }
    }),
  );
});

test("replayChain gives the source of the last outcome of each promise", async () => {
  const mark = { ...outcomeBody(4, 2, "overdue_unknown", VOLTA, "watchdog"), evidence_sha256: null };
  const entries = await chain([promiseBody(1, 1, VOLTA, true), outcomeBody(2, 1, "kept", VOLTA, "demo"), promiseBody(3, 2), mark, outcomeBody(5, 2, "kept"), promiseBody(6, 3)]);
  assert.deepEqual([...replayChain(entries).get(VOLTA).sources], [[1, "demo"], [2, "signed_answer"], [3, null]]);
});

test("verifyChain refuses an unknown entry type and a promise without the right signed hash", async () => {
  const unknown = await chain([promiseBody(1, 1), { type: "note", seq: 2, promise_id: 1 }]);
  assert.deepEqual(await verifyChain(unknown), { ok: false, seq: 2, reason: "unknown_type" });
  const unsigned = await chain([{ ...promiseBody(1, 1), signed_sha256: null }]);
  assert.deepEqual(await verifyChain(unsigned), { ok: false, seq: 1, reason: "bad_promise" });
  const demoBadHash = await chain([{ ...promiseBody(1, 1, VOLTA, true), signed_sha256: "nothex" }]);
  assert.deepEqual(await verifyChain(demoBadHash), { ok: false, seq: 1, reason: "bad_promise" });
});

test("a signed promise of a demo item is demo, takes a signed outcome and counts under demo", async () => {
  const demoItem = { ...promiseBody(1, 1, VOLTA, true), signed_sha256: "a".repeat(64) };
  const entries = await chain([demoItem, outcomeBody(2, 1, "broken"), promiseBody(3, 2)]);
  assert.equal((await verifyChain(entries)).ok, true);
  const volta = replayChain(entries).get(VOLTA);
  assert.deepEqual({ count: volta.count, kept: volta.kept, broken: volta.broken }, { count: 1, kept: 0, broken: 0 });
  assert.deepEqual(volta.demo, { count: 1, kept: 0, broken: 1 });
  // The watchdog does not set an outcome on a demo promise.
  const watchdogOnDemo = await chain([demoItem, { ...outcomeBody(2, 1, "overdue_unknown", VOLTA, "watchdog"), evidence_sha256: null }]);
  assert.deepEqual(await verifyChain(watchdogOnDemo), { ok: false, seq: 2, reason: "outcome_mismatch" });
  // A demo outcome by the operator needs a promise without a signature.
  const operatorOnSigned = await chain([demoItem, outcomeBody(2, 1, "kept", VOLTA, "demo")]);
  assert.deepEqual(await verifyChain(operatorOnSigned), { ok: false, seq: 2, reason: "outcome_mismatch" });
});

test("verifyChain refuses a second promise entry with the same promise_id", async () => {
  const twice = await chain([promiseBody(1, 1), promiseBody(2, 1)]);
  assert.deepEqual(await verifyChain(twice), { ok: false, seq: 2, reason: "duplicate_promise" });
});

test("property: a change of any field of any entry is found at that entry", async () => {
  const entries = await chain(sample());
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: entries.length - 1 }), fc.string({ minLength: 1 }), async (index, value) => {
      const fields = Object.keys(entries[index].body).filter((key) => key !== "seq");
      const field = fields[value.length % fields.length];
      fc.pre(entries[index].body[field] !== value);
      const changed = entries.map((entry, i) => (i === index ? { ...entry, body: { ...entry.body, [field]: value } } : entry));
      const result = await verifyChain(changed);
      assert.equal(result.ok, false);
      assert.equal(result.seq, index + 1);
    }),
    { numRuns: 200 },
  );
});

test("property: dropping or swapping entries breaks the chain", async () => {
  const entries = await chain(sample());
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: entries.length - 2 }), async (index) => {
      const swapped = [...entries];
      [swapped[index], swapped[index + 1]] = [swapped[index + 1], swapped[index]];
      assert.equal((await verifyChain(swapped)).ok, false);
      const dropped = entries.filter((_, i) => i !== index);
      assert.equal((await verifyChain(dropped)).ok, false);
    }),
  );
});

test("replayChain counts signed and demo records apart for each shop", async () => {
  const entries = await chain([...sample(), outcomeBody(6, 3, "overdue_unknown", NORTH, "watchdog")]);
  const shops = replayChain(entries);
  const volta = shops.get(VOLTA);
  assert.equal(volta.count, 1);
  assert.equal(volta.kept, 0);
  assert.equal(volta.broken, 1);
  assert.equal(volta.overdue, 0);
  assert.deepEqual(volta.demo, { count: 1, kept: 1, broken: 0 });
  assert.deepEqual([...volta.outcomes], [[1, "kept"], [2, "broken"]]);
  const north = shops.get(NORTH);
  assert.equal(north.count, 1);
  assert.equal(north.overdue, 1);
  assert.deepEqual(north.demo, { count: 0, kept: 0, broken: 0 });
});

test("replayChain: a later outcome entry replaces an earlier one", async () => {
  const entries = await chain([promiseBody(1, 1), outcomeBody(2, 1, "kept"), outcomeBody(3, 1, "broken")]);
  const volta = replayChain(entries).get(VOLTA);
  assert.equal(volta.kept, 0);
  assert.equal(volta.broken, 1);
  assert.equal(volta.outcomes.get(1), "broken");
});

test("a signed checkpoint verifies with the ledger key and fails after a change", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const keys = { keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: jwk.x }] };
  const statement = { v: 1, kind: "ledger_checkpoint", log: "firm-offer-ledger", size: 3, head: "c".repeat(64), issued_at: "2026-12-18T12:00:00.000Z" };
  const envelope = await signCheckpoint(statement, jwk, "l1");
  assert.deepEqual(await verifyCheckpoint(envelope, keys), { ok: true, statement });
  assert.deepEqual(await verifyCheckpoint({ ...envelope, statement: { ...statement, size: 2 } }, keys), { ok: false, reason: "bad_signature" });
  assert.deepEqual(await verifyCheckpoint({ ...envelope, kid: "l2" }, keys), { ok: false, reason: "key_unavailable" });
  const odd = await signCheckpoint({ ...statement, head: "nothex" }, jwk, "l1");
  assert.deepEqual(await verifyCheckpoint(odd, keys), { ok: false, reason: "bad_checkpoint" });
  const otherLog = await signCheckpoint({ ...statement, log: "another-log" }, jwk, "l1");
  assert.deepEqual(await verifyCheckpoint(otherLog, keys), { ok: false, reason: "bad_checkpoint" });
});

function stockChangeBody(seq, changes = {}) {
  return {
    type: "demo_stock_change",
    seq,
    shop: VOLTA,
    item_id: "echo-mini",
    stock: 1,
    source: "demo-owner",
    changed_at: "2026-12-20T10:00:00.000Z",
    evidence_sha256: "c".repeat(64),
    recorded_at: "2026-12-20T10:00:01.000Z",
    ...changes,
  };
}

test("a demo stock change is a valid entry and changes no count", async () => {
  const before = [promiseBody(1, 1), outcomeBody(2, 1, "kept")];
  const entries = await chain([...before, stockChangeBody(3)]);
  assert.equal((await verifyChain(entries)).ok, true);
  assert.deepEqual(replayChain(entries), replayChain(await chain(before)));
});

test("a demo stock change with another source, level or without evidence is bad", async () => {
  for (const bad of [{ source: "signed_answer" }, { stock: 2 }, { evidence_sha256: null }, { shop: "" }, { item_id: 5 }]) {
    const entries = await chain([promiseBody(1, 1), stockChangeBody(2, bad)]);
    assert.deepEqual(await verifyChain(entries), { ok: false, seq: 2, reason: "bad_stock_change" }, JSON.stringify(bad));
  }
});

function deliveryBody(seq, promiseId, deliveredOn = "2026-12-20", changes = {}) {
  return {
    type: "delivery",
    seq,
    promise_id: promiseId,
    shop: VOLTA,
    delivered_on: deliveredOn,
    source: "shop",
    reported_at: "2026-12-22T10:00:00.000Z",
    evidence_sha256: "d".repeat(64),
    recorded_at: "2026-12-22T10:00:01.000Z",
    ...changes,
  };
}

// A signed promise of a demo item.
function demoItemPromise(seq, promiseId) {
  return { ...promiseBody(seq, promiseId, VOLTA, true), signed_sha256: "a".repeat(64) };
}

test("replayChain compares the reported date with the promised date and leaves the stock outcome", async () => {
  const entries = await chain([
    promiseBody(1, 1), promiseBody(2, 2), promiseBody(3, 3), outcomeBody(4, 1, "kept"),
    deliveryBody(5, 1, "2026-12-20"), deliveryBody(6, 2, "2026-12-21"), deliveryBody(7, 3, "2026-12-19"),
    demoItemPromise(8, 4), deliveryBody(9, 4, "2027-03-01", { source: "demo-owner" }),
  ]);
  assert.equal((await verifyChain(entries)).ok, true);
  const volta = replayChain(entries).get(VOLTA);
  assert.deepEqual(volta.delivery, { on_time: 2, late: 1, demo: { on_time: 0, late: 1 } });
  assert.deepEqual({ kept: volta.kept, broken: volta.broken, demo: volta.demo }, { kept: 1, broken: 0, demo: { count: 1, kept: 0, broken: 0 } });
  assert.deepEqual(volta.deliveries.get(2), { delivered_on: "2026-12-21", result: "late", source: "shop", reported_at: "2026-12-22T10:00:00.000Z" });
  assert.equal(volta.outcomes.get(2), null);
});

test("a delivery after the mark of the watchdog takes the promise out of the overdue count", async () => {
  const mark = { ...outcomeBody(2, 1, "overdue_unknown", VOLTA, "watchdog"), evidence_sha256: null };
  assert.equal(replayChain(await chain([promiseBody(1, 1), mark])).get(VOLTA).overdue, 1);
  const entries = await chain([promiseBody(1, 1), mark, deliveryBody(3, 1)]);
  assert.equal((await verifyChain(entries)).ok, true);
  assert.equal(replayChain(entries).get(VOLTA).overdue, 0);
  // The other order is an error: the watchdog must not mark a delivered promise.
  const late = await chain([promiseBody(1, 1), deliveryBody(2, 1), { ...mark, seq: 3 }]);
  assert.deepEqual(await verifyChain(late), { ok: false, seq: 3, reason: "outcome_mismatch" });
});

test("verifyChain refuses a delivery that is early, repeated or does not match its promise", async () => {
  assert.deepEqual(await verifyChain(await chain([deliveryBody(1, 1)])), { ok: false, seq: 1, reason: "delivery_before_promise" });
  const twice = await chain([promiseBody(1, 1), deliveryBody(2, 1), deliveryBody(3, 1, "2026-12-19")]);
  assert.deepEqual(await verifyChain(twice), { ok: false, seq: 3, reason: "duplicate_delivery" });
  const bad = [
    { shop: NORTH }, { source: "demo-owner" }, { source: "watchdog" }, { evidence_sha256: null }, { delivered_on: "2026-02-30" },
    { delivered_on: null }, { recorded_at: "soon" },
    // 2026-12-24 had not started anywhere at the time of the record.
    { delivered_on: "2026-12-24" },
  ];
  for (const changes of bad) {
    const entries = await chain([promiseBody(1, 1), deliveryBody(2, 1, "2026-12-20", changes)]);
    assert.deepEqual(await verifyChain(entries), { ok: false, seq: 2, reason: "bad_delivery" }, JSON.stringify(changes));
  }
  // A demo item needs the source "demo-owner", and an unsigned record takes no delivery.
  for (const promise of [demoItemPromise(1, 1), promiseBody(1, 1, VOLTA, true)]) {
    const source = promise.signed_sha256 ? "shop" : "demo-owner";
    const entries = await chain([promise, deliveryBody(2, 1, "2026-12-20", { source })]);
    assert.deepEqual(await verifyChain(entries), { ok: false, seq: 2, reason: "bad_delivery" });
  }
});
