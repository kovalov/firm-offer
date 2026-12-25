// The hash chain of the promise ledger.
//
// Each change of the ledger is one entry: a recorded promise, a new stock outcome of a promise,
// the shop's report of its delivery (delivery), or a change of the stock of a demo item
// (demo_stock_change), which a visitor made as "shop owner".
// An entry has a number (seq, from 1 without gaps), a body (the public data of the change)
// and a hash. The hash of entry n is the SHA-256 of the hash of entry n - 1, a new line and
// the canonical JSON of the body of entry n, as lower-case hex. Entry 1 uses GENESIS (64
// zeros) as the previous hash. So a change of any earlier entry changes every later hash.
//
// A published hash must have a shop signature in its input (signedSha256, envelopeSha256).
// A hash of a statement alone can be found by trial: the ref is short and there are five
// delivery cities. That would show the buyer's city, which the ledger does not publish.
//
// The Worker (worker/src/ledger-chain-store.js) and scripts/verify-ledger.mjs use this
// module. It runs in Workers and in Node and uses only Web APIs.

import { canonicalJson } from "./canonical-json.js";
import { DEMO_OWNER, DEMO_STOCK_LEVELS, deliveryResult, isCalendarDate, latestStartedDate } from "./offer.js";

export const GENESIS = "0".repeat(64);

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Return the hash of an entry: hex SHA-256 of prevHex, "\n" and the canonical body.
 */
export function entryHash(prevHex, body) {
  return sha256Hex(`${prevHex}\n${canonicalJson(body)}`);
}

/**
 * Return the hash of a signed statement as the ledger keeps it: hex SHA-256 of the signature,
 * "\n" and the canonical statement. Return null when there is no signature (a record that the operator added).
 */
export async function signedSha256(signature, statement) {
  if (typeof signature !== "string" || signature === "") return null;
  return sha256Hex(`${signature}\n${canonicalJson(statement)}`);
}

/**
 * Return the hex SHA-256 of the canonical JSON of a signed envelope.
 */
export function envelopeSha256(envelope) {
  return sha256Hex(canonicalJson(envelope));
}

const HEX64 = /^[0-9a-f]{64}$/;

// A demo promise is either a record that the operator added (no signature, its outcome has
// source "demo") or a signed promise for a demo item (its outcome comes from a signed answer).
function outcomeMatches(body, promise) {
  if (body.shop !== promise.shop) return false;
  if (body.source === "demo") return promise.demo && !promise.signed;
  if (body.source === "signed_answer") {
    return promise.signed && typeof body.evidence_sha256 === "string" && HEX64.test(body.evidence_sha256);
  }
  // The watchdog marks only a promise without a report of its delivery.
  return body.source === "watchdog" && !promise.demo && promise.deliveredOn === null;
}

const CLOCK_SKEW_MS = 5 * 60 * 1000;

// The order and the times of the outcomes of one promise. These are the rules of the Worker
// (replaces in worker/src/ledger-chain-store.js, outcomeFor and answerTimeOk in
// worker/src/ledger.js), so a chain that breaks them was not written by the Worker.
function outcomeAllowed(body, promise) {
  const { last } = promise;
  if (body.source === "watchdog") return body.outcome === "overdue_unknown" && last === null;
  if (body.outcome !== "kept" && body.outcome !== "broken") return false;
  if (body.source === "demo") return last === null;
  // An answer without a time gives NaN, and each comparison with NaN is false.
  const at = Date.parse(body.answered_at);
  if (!(at < promise.expiresAt && at <= Date.parse(body.recorded_at) + CLOCK_SKEW_MS)) return false;
  if (last === null || last.source === "watchdog") return true;
  // A signed "broken" is final. It replaces a "kept" only with an earlier time.
  return last.outcome === "kept" && body.outcome === "broken" && at < last.at;
}

// A delivery belongs to a signed promise of the same shop and has the hash of the shop's signed
// report. Its source says if a visitor chose the date (a demo item) or the shop reported it.
// Only a visitor can choose a date in the future.
function deliveryMatches(body, promise) {
  const recordedAt = Date.parse(body.recorded_at);
  return (
    body.shop === promise.shop &&
    promise.signed &&
    body.source === (promise.demo ? DEMO_OWNER : "shop") &&
    isCalendarDate(body.delivered_on) &&
    !Number.isNaN(recordedAt) &&
    (promise.demo || body.delivered_on <= latestStartedDate(recordedAt)) &&
    typeof body.evidence_sha256 === "string" && HEX64.test(body.evidence_sha256)
  );
}

// A stock change has the source "demo-owner" and the hash of the shop's signed change.
function isStockChange(body) {
  return (
    typeof body.shop === "string" && body.shop !== "" &&
    typeof body.item_id === "string" && body.item_id !== "" &&
    body.source === DEMO_OWNER &&
    DEMO_STOCK_LEVELS.includes(body.stock) &&
    typeof body.evidence_sha256 === "string" && HEX64.test(body.evidence_sha256)
  );
}

/**
 * Check a list of entries [{ seq, hash, body }] from entry 1.
 *
 * Return { ok: true, size, head } or { ok: false, seq, reason } for the first bad entry.
 * Reasons: gap (seq is not the next number), seq_mismatch (body.seq is not seq), bad_hash,
 * unknown_type, duplicate_promise (a second promise entry with the same promise_id),
 * bad_promise (a promise that is not demo has no hash of its signed statement),
 * outcome_before_promise (an outcome of a promise that no earlier entry records),
 * outcome_mismatch (the outcome names another shop, a demo source on a signed promise, a
 * signed answer on a promise without a signature or without its evidence hash, or a watchdog
 * outcome on a demo promise or after a delivery), outcome_not_allowed (an unknown outcome, an
 * answer without a time, not before expires_at or from the future, or an outcome that
 * cannot replace the earlier one: a signed "broken" is final), delivery_before_promise, bad_delivery (the
 * delivery names another shop, has the wrong source, a date that is not possible or no evidence
 * hash), duplicate_delivery (the first report is final), bad_stock_change (a demo_stock_change
 * without the source "demo-owner", an allowed level or its evidence hash).
 */
export async function verifyChain(entries) {
  let prev = GENESIS;
  const promises = new Map();
  for (let index = 0; index < entries.length; index += 1) {
    const { seq, hash, body } = entries[index];
    const expected = index + 1;
    if (seq !== expected) return { ok: false, seq, reason: "gap" };
    if (body?.seq !== seq) return { ok: false, seq, reason: "seq_mismatch" };
    if ((await entryHash(prev, body)) !== hash) return { ok: false, seq, reason: "bad_hash" };
    if (!["promise", "outcome", "delivery", "demo_stock_change"].includes(body.type)) return { ok: false, seq, reason: "unknown_type" };
    if (body.type === "demo_stock_change") {
      if (!isStockChange(body)) return { ok: false, seq, reason: "bad_stock_change" };
    } else if (body.type === "promise") {
      if (promises.has(body.promise_id)) return { ok: false, seq, reason: "duplicate_promise" };
      // A signed promise has the hash of its signed statement. Only a demo promise can have none.
      const signed = typeof body.signed_sha256 === "string" && HEX64.test(body.signed_sha256);
      if (!signed && !(body.demo === true && body.signed_sha256 === null)) return { ok: false, seq, reason: "bad_promise" };
      promises.set(body.promise_id, { shop: body.shop, demo: body.demo === true, signed, expiresAt: Date.parse(body.expires_at), last: null, deliveredOn: null });
    } else if (body.type === "delivery") {
      const promise = promises.get(body.promise_id);
      if (!promise) return { ok: false, seq, reason: "delivery_before_promise" };
      if (promise.deliveredOn !== null) return { ok: false, seq, reason: "duplicate_delivery" };
      if (!deliveryMatches(body, promise)) return { ok: false, seq, reason: "bad_delivery" };
      promise.deliveredOn = body.delivered_on;
    } else {
      const promise = promises.get(body.promise_id);
      if (!promise) return { ok: false, seq, reason: "outcome_before_promise" };
      if (!outcomeMatches(body, promise)) return { ok: false, seq, reason: "outcome_mismatch" };
      if (!outcomeAllowed(body, promise)) return { ok: false, seq, reason: "outcome_not_allowed" };
      promise.last = { outcome: body.outcome, source: body.source, at: Date.parse(body.answered_at) };
    }
    prev = hash;
  }
  return { ok: true, size: entries.length, head: prev };
}

/**
 * Replay the entries and return, for each shop, what GET /ledger/promises must count:
 * Map shop -> { count, kept, broken, overdue, demo: { count, kept, broken },
 *   delivery: { on_time, late, demo: { on_time, late } }, outcomes, sources, deliveries }.
 * count, kept, broken and overdue count the promises that are not demo. demo counts the demo promises.
 * overdue does not count a promise whose delivery the shop reported.
 * outcomes is Map promise_id -> the outcome of the last outcome entry, or null.
 * sources is Map promise_id -> the source of the last outcome entry, or null.
 * deliveries is Map promise_id -> { delivered_on, result, source, reported_at }, or null. No entry
 * says "on time" or "late": result comes from the promised date and the reported date here.
 * A demo_stock_change changes no count.
 */
// Call verifyChain first: replayChain trusts the entries it gets.
export function replayChain(entries) {
  const promises = new Map();
  for (const { body } of entries) {
    if (body.type === "promise") {
      promises.set(body.promise_id, { shop: body.shop, demo: body.demo === true, promised: body.delivery_date, outcome: null, source: null, delivery: null });
    }
    else if (body.type === "outcome" && promises.has(body.promise_id)) Object.assign(promises.get(body.promise_id), { outcome: body.outcome, source: body.source });
    else if (body.type === "delivery" && promises.has(body.promise_id)) {
      const promise = promises.get(body.promise_id);
      const { delivered_on, source, reported_at } = body;
      promise.delivery = { delivered_on, result: deliveryResult(promise.promised, delivered_on), source, reported_at };
    }
  }
  const shops = new Map();
  for (const [id, promise] of promises) {
    if (!shops.has(promise.shop)) {
      shops.set(promise.shop, {
        count: 0, kept: 0, broken: 0, overdue: 0,
        demo: { count: 0, kept: 0, broken: 0 },
        delivery: { on_time: 0, late: 0, demo: { on_time: 0, late: 0 } },
        outcomes: new Map(),
        sources: new Map(),
        deliveries: new Map(),
      });
    }
    const shop = shops.get(promise.shop);
    shop.outcomes.set(id, promise.outcome);
    shop.sources.set(id, promise.source);
    shop.deliveries.set(id, promise.delivery);
    const target = promise.demo ? shop.demo : shop;
    target.count += 1;
    if (promise.outcome === "kept") target.kept += 1;
    if (promise.outcome === "broken") target.broken += 1;
    if (promise.outcome === "overdue_unknown" && !promise.demo && !promise.delivery) shop.overdue += 1;
    if (promise.delivery) (promise.demo ? shop.delivery.demo : shop.delivery)[promise.delivery.result] += 1;
  }
  return shops;
}

// The signed checkpoint of the chain: { v: 1, kind: "ledger_checkpoint", log, size, head,
// issued_at }, signed with the ledger key (Ed25519) over its canonical JSON, in the same
// envelope as an offer: { statement, signature, kid }. Anyone who keeps a checkpoint can
// later check that the chain still starts with the same entries (scripts/verify-ledger.mjs).

const ED25519 = { name: "Ed25519" };

function toBase64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * Sign a checkpoint statement with the ledger's private Ed25519 JWK. Return the envelope.
 */
export async function signCheckpoint(statement, privateJwk, kid) {
  const { kty, crv, x, d } = privateJwk;
  const key = await crypto.subtle.importKey("jwk", { kty, crv, x, d }, ED25519, false, ["sign"]);
  const signature = await crypto.subtle.sign(ED25519, key, new TextEncoder().encode(canonicalJson(statement)));
  return { statement, signature: toBase64url(new Uint8Array(signature)), kid };
}

/**
 * Check a checkpoint envelope with the ledger's JWK Set. Return { ok: true, statement } or
 * { ok: false, reason } with reason key_unavailable, bad_signature or bad_checkpoint.
 * This function never throws.
 */
export async function verifyCheckpoint(envelope, keys) {
  try {
    const jwk = keys?.keys?.find?.((entry) => entry?.kid === envelope?.kid);
    if (!jwk || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return { ok: false, reason: "key_unavailable" };
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, ED25519, false, ["verify"]);
    const signature = fromBase64url(envelope.signature);
    if (!signature || signature.length !== 64) return { ok: false, reason: "bad_signature" };
    const text = canonicalJson(envelope.statement);
    if (!(await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(text)))) {
      return { ok: false, reason: "bad_signature" };
    }
    const statement = JSON.parse(text);
    const valid =
      statement.v === 1 &&
      statement.kind === "ledger_checkpoint" &&
      statement.log === "firm-offer-ledger" &&
      Number.isSafeInteger(statement.size) &&
      statement.size >= 0 &&
      typeof statement.head === "string" &&
      /^[0-9a-f]{64}$/.test(statement.head);
    return valid ? { ok: true, statement } : { ok: false, reason: "bad_checkpoint" };
  } catch {
    return { ok: false, reason: "bad_signature" };
  }
}
