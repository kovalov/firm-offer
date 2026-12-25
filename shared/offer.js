// Sign a shop's offer statement and check an offer envelope.
//
// A shop signs the canonical JSON of its statement with Ed25519. The comparison site
// checks the envelope with the shop's public key. Any failed check gives "unconfirmed":
// "confirmed" needs every check to pass.
//
// This module runs in the browser, in Pages Functions and in Node. It uses only Web APIs.

import { canonicalJson } from "./canonical-json.js";
import { REF_PATTERN } from "./ref.js";

const ED25519 = { name: "Ed25519" };
const SIGNATURE_BYTES = 64;
const PUBLIC_KEY_BYTES = 32;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

// The clock of a shop can be a little ahead of the clock of the checker. So the time of a
// signature can be this much in the future.
export const CLOCK_SKEW_MS = 5 * 60_000;

// The shop's word for the delivery terms of one option in a set of options.
export const OFFER_TERMS = ["express", "standard", "economy"];

/**
 * A check failed with a reason from the contract.
 */
class Unconfirmed extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

export function encodeBase64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decode base64url without padding. Return null for text that is not strict base64url.
 */
export function decodeBase64url(text) {
  if (typeof text !== "string" || !BASE64URL.test(text) || text.length % 4 === 1) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  // Reject text with extra bits in the last character: each signature has one encoding.
  return encodeBase64url(bytes) === text ? bytes : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isText(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Read an own field only. A field that comes from Object.prototype does not count.
 */
function own(value, key) {
  return isPlainObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function isItem(value) {
  return isText(own(value, "id")) && isText(own(value, "title"));
}

function parseTimestamp(value) {
  if (typeof value !== "string" || !TIMESTAMP.test(value)) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  // Some engines accept "24:00" or "02-30" and move the time. A real time writes back the same.
  const written = new Date(time).toISOString();
  return written === value || written === value.replace("Z", ".000Z") ? time : null;
}

export function isCalendarDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/**
 * Sign a statement. Return the envelope { statement, signature, kid }.
 */
export async function signStatement(statement, privateJwk, kid) {
  // Refuse to sign a statement that the comparison site would not accept.
  try {
    checkStatementShape(statement);
  } catch {
    throw new TypeError("signStatement: the statement does not follow the offer contract");
  }
  // Import only the key fields. Some runtimes refuse other JWK fields, such as key_ops.
  const { kty, crv, x, d } = privateJwk;
  const key = await crypto.subtle.importKey("jwk", { kty, crv, x, d }, ED25519, false, ["sign"]);
  const data = new TextEncoder().encode(canonicalJson(statement));
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, key, data));
  return { statement, signature: encodeBase64url(signature), kid };
}

/**
 * Find the public key with this kid in a JWK Set and import it.
 */
async function importPublicKey(keys, kid) {
  if (!isPlainObject(keys) || !Array.isArray(keys.keys)) throw new Unconfirmed("key_unavailable");
  const jwk = keys.keys.find((entry) => isPlainObject(entry) && entry.kid === kid);
  if (!jwk || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") throw new Unconfirmed("key_unavailable");
  const x = decodeBase64url(jwk.x);
  if (!x || x.length !== PUBLIC_KEY_BYTES) throw new Unconfirmed("key_unavailable");
  try {
    return await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, ED25519, false, ["verify"]);
  } catch {
    throw new Unconfirmed("key_unavailable");
  }
}

/**
 * Check that a signed statement follows the contract. The reason for a failure is
 * bad_signature: the shop signed a statement that is not a valid offer.
 */
function checkStatementShape(statement) {
  const fail = () => {
    throw new Unconfirmed("bad_signature");
  };
  const field = (key) => own(statement, key);
  if (field("v") !== 1) fail();
  if (typeof field("ref") !== "string" || !REF_PATTERN.test(field("ref"))) fail();
  if (typeof field("shop") !== "string") fail();
  if (!isItem(field("item"))) fail();
  if (!isText(field("city"))) fail();
  const issued = parseTimestamp(field("issued_at"));
  const expires = parseTimestamp(field("expires_at"));
  if (issued === null || expires === null || expires <= issued) fail();
  const alternative = field("alternative");
  if (alternative !== null && !isItem(alternative)) fail();
  // An option of a set has both set and terms. A statement can also have neither of them.
  const hasSet = isPlainObject(statement) && Object.hasOwn(statement, "set");
  const hasTerms = isPlainObject(statement) && Object.hasOwn(statement, "terms");

  if (field("kind") === "offer") {
    if (hasSet !== hasTerms) fail();
    if (hasSet) {
      const set = field("set");
      if (typeof set !== "string" || !REF_PATTERN.test(set)) fail();
      if (!OFFER_TERMS.includes(field("terms"))) fail();
    }
    const price = field("price");
    const amount = own(price, "amount_minor");
    const currency = own(price, "currency");
    if (!Number.isSafeInteger(amount) || amount <= 0) fail();
    if (typeof currency !== "string" || !CURRENCY.test(currency)) fail();
    if (!isCalendarDate(field("delivery_date"))) fail();
    return "confirmed";
  }
  if (field("kind") === "out_of_stock") {
    // Only an offer can be an option of a set.
    if (hasSet || hasTerms) fail();
    if (field("price") !== null || field("delivery_date") !== null) fail();
    return "out_of_stock";
  }
  return fail();
}

async function check(envelope, { expectedShop, keys, now }) {
  if (envelope === null || envelope === undefined || (isPlainObject(envelope) && envelope.found === false)) {
    throw new Unconfirmed("offer_not_found");
  }
  // Wrong options are a fault of the caller. The function must not throw, so it reports
  // bad_signature, and the row stays unconfirmed.
  if (!(now instanceof Date) || Number.isNaN(now.getTime()) || typeof expectedShop !== "string") {
    throw new Unconfirmed("bad_signature");
  }
  if (!isPlainObject(envelope) || !isPlainObject(envelope.statement) || typeof envelope.kid !== "string") {
    throw new Unconfirmed("bad_signature");
  }
  const signature = decodeBase64url(envelope.signature);
  if (!signature || signature.length !== SIGNATURE_BYTES) throw new Unconfirmed("bad_signature");

  // The signature check comes first. A changed shop or expiry time must fail here.
  const key = await importPublicKey(keys, envelope.kid);
  const text = canonicalJson(envelope.statement);
  if (!(await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(text)))) {
    throw new Unconfirmed("bad_signature");
  }

  // Check and return a copy made from the signed text: the caller gets the data that was verified.
  const statement = JSON.parse(text);
  const state = checkStatementShape(statement);
  if (statement.shop !== expectedShop) throw new Unconfirmed("wrong_shop");
  if (Date.parse(statement.expires_at) <= now.getTime()) throw new Unconfirmed("expired");
  // An offer with a later time is not a promise yet. The ledger refuses it too.
  if (Date.parse(statement.issued_at) > now.getTime() + CLOCK_SKEW_MS) throw new Unconfirmed("not_yet_valid");
  return { state, statement };
}

/**
 * Check an offer envelope from a shop.
 *
 * Return { state: "confirmed" | "out_of_stock", statement } when every check passes.
 * Otherwise return { state: "unconfirmed", reason } with a reason from the contract.
 * This function never throws.
 */
export async function verifyEnvelope(envelope, options = {}) {
  try {
    return await check(envelope, options ?? {});
  } catch (error) {
    return { state: "unconfirmed", reason: error instanceof Unconfirmed ? error.reason : "bad_signature" };
  }
}

// The shop's signed answer to a reservation. The shop signs it with the same key and in the
// same way as an offer. The kinds "reservation" and "reservation_refused" are not offer
// kinds, so an answer never passes the offer check, and an offer never passes this check.
// The promise ledger uses the answer to set the stock outcome of a recorded promise.

export const ANSWER_REASONS = ["not_found", "out_of_stock", "expired", "duplicate"];

const ANSWER_FIELDS = {
  reservation: ["answered_at", "kind", "ref", "reservation_id", "shop", "v"],
  reservation_refused: ["answered_at", "kind", "reason", "ref", "shop", "v"],
};

/**
 * Check that a statement is an answer to a reservation. Throw Unconfirmed("bad_signature")
 * when it is not: the shop signed a statement that is not a valid answer.
 */
function checkAnswerShape(statement) {
  const fail = () => {
    throw new Unconfirmed("bad_signature");
  };
  if (!isPlainObject(statement)) fail();
  const wanted = ANSWER_FIELDS[own(statement, "kind")];
  if (!wanted) fail();
  const found = Object.keys(statement).sort();
  if (found.length !== wanted.length || found.some((key, index) => key !== wanted[index])) fail();
  if (statement.v !== 1) fail();
  if (typeof statement.ref !== "string" || !REF_PATTERN.test(statement.ref)) fail();
  if (typeof statement.shop !== "string") fail();
  if (parseTimestamp(statement.answered_at) === null) fail();
  if (statement.kind === "reservation" && !isText(statement.reservation_id)) fail();
  if (statement.kind === "reservation_refused" && !ANSWER_REASONS.includes(statement.reason)) fail();
}

async function signWith(statement, privateJwk, kid) {
  const { kty, crv, x, d } = privateJwk;
  const key = await crypto.subtle.importKey("jwk", { kty, crv, x, d }, ED25519, false, ["sign"]);
  const data = new TextEncoder().encode(canonicalJson(statement));
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, key, data));
  return { statement, signature: encodeBase64url(signature), kid };
}

/**
 * Sign the answer to a reservation. Return the envelope { statement, signature, kid }.
 */
export async function signAnswer(statement, privateJwk, kid) {
  try {
    checkAnswerShape(statement);
  } catch {
    throw new TypeError("signAnswer: the statement is not an answer to a reservation");
  }
  return signWith(statement, privateJwk, kid);
}

/**
 * Check the signature of an envelope, then its statement with checkShape, then the shop.
 * Return the statement. Throw Unconfirmed when a check fails.
 */
async function checkSigned(envelope, { expectedShop, keys }, checkShape) {
  if (typeof expectedShop !== "string") throw new Unconfirmed("bad_signature");
  if (!isPlainObject(envelope) || !isPlainObject(envelope.statement) || typeof envelope.kid !== "string") {
    throw new Unconfirmed("bad_signature");
  }
  const signature = decodeBase64url(envelope.signature);
  if (!signature || signature.length !== SIGNATURE_BYTES) throw new Unconfirmed("bad_signature");
  const key = await importPublicKey(keys, envelope.kid);
  const text = canonicalJson(envelope.statement);
  if (!(await crypto.subtle.verify(ED25519, key, signature, new TextEncoder().encode(text)))) {
    throw new Unconfirmed("bad_signature");
  }
  const statement = JSON.parse(text);
  checkShape(statement);
  if (statement.shop !== expectedShop) throw new Unconfirmed("wrong_shop");
  return statement;
}

/**
 * Check the shop's signed answer to a reservation.
 *
 * Return { state: "answered", statement } when the signature and the shape are correct.
 * Otherwise return { state: "unconfirmed", reason } with reason bad_signature,
 * key_unavailable or wrong_shop. The function does not check times: the ledger applies
 * its time rule. This function never throws.
 */
export async function verifyAnswer(envelope, options = {}) {
  try {
    return { state: "answered", statement: await checkSigned(envelope, options ?? {}, checkAnswerShape) };
  } catch (error) {
    return { state: "unconfirmed", reason: error instanceof Unconfirmed ? error.reason : "bad_signature" };
  }
}

// The shop's signed change of the stock of a demo item. A visitor makes it in "Shop owner
// (demo)" on the shop's page (shop-server/handlers.js). The public ledger keeps each change,
// so everybody can see it next to the promises. source is always "demo-owner": no real shop
// owner made the change. The kind is not an offer kind or an answer kind.

export const DEMO_STOCK_LEVELS = [0, 1, 5];
export const DEMO_OWNER = "demo-owner";
const STOCK_CHANGE_FIELDS = ["changed_at", "item_id", "kind", "shop", "source", "stock", "v"];

function checkStockChangeShape(statement) {
  const fail = () => {
    throw new Unconfirmed("bad_signature");
  };
  if (!isPlainObject(statement)) fail();
  const found = Object.keys(statement).sort();
  if (found.length !== STOCK_CHANGE_FIELDS.length || found.some((key, index) => key !== STOCK_CHANGE_FIELDS[index])) fail();
  if (statement.v !== 1 || statement.kind !== "demo_stock_change" || statement.source !== DEMO_OWNER) fail();
  if (typeof statement.shop !== "string" || !isText(statement.item_id)) fail();
  if (!DEMO_STOCK_LEVELS.includes(statement.stock)) fail();
  if (parseTimestamp(statement.changed_at) === null) fail();
}

/**
 * Sign a stock change of a demo item. Return the envelope { statement, signature, kid }.
 */
export async function signStockChange(statement, privateJwk, kid) {
  try {
    checkStockChangeShape(statement);
  } catch {
    throw new TypeError("signStockChange: the statement is not a stock change of a demo item");
  }
  return signWith(statement, privateJwk, kid);
}

/**
 * Check a signed stock change. Return { state: "changed", statement }, or
 * { state: "unconfirmed", reason } with reason bad_signature, key_unavailable or wrong_shop.
 * The function does not check the time or the demo items: the ledger does. It never throws.
 */
export async function verifyStockChange(envelope, options = {}) {
  try {
    return { state: "changed", statement: await checkSigned(envelope, options ?? {}, checkStockChangeShape) };
  } catch (error) {
    return { state: "unconfirmed", reason: error instanceof Unconfirmed ? error.reason : "bad_signature" };
  }
}

// The shop's signed report of a delivery. The offer promised a delivery date, and this
// statement names the day when the item arrived. The shop signs it with the same key as its
// offers. It is the word of the shop: no buyer and no carrier confirms the date. source is
// "demo-owner" for a demo item, where a visitor chose the day in "Shop owner (demo)", and
// "shop" for every other item. The statement does not say "on time" or "late": each reader
// compares the two dates (deliveryResult).

export const DELIVERY_SOURCES = ["shop", DEMO_OWNER];
const DELIVERY_FIELDS = ["delivered_on", "kind", "ref", "reported_at", "shop", "source", "v"];

function checkDeliveryShape(statement) {
  const fail = () => {
    throw new Unconfirmed("bad_signature");
  };
  if (!isPlainObject(statement)) fail();
  const found = Object.keys(statement).sort();
  if (found.length !== DELIVERY_FIELDS.length || found.some((key, index) => key !== DELIVERY_FIELDS[index])) fail();
  if (statement.v !== 1 || statement.kind !== "delivery_report" || !DELIVERY_SOURCES.includes(statement.source)) fail();
  if (typeof statement.ref !== "string" || !REF_PATTERN.test(statement.ref)) fail();
  if (typeof statement.shop !== "string") fail();
  if (!isCalendarDate(statement.delivered_on)) fail();
  if (parseTimestamp(statement.reported_at) === null) fail();
}

/**
 * Sign a report of a delivery. Return the envelope { statement, signature, kid }.
 */
export async function signDelivery(statement, privateJwk, kid) {
  try {
    checkDeliveryShape(statement);
  } catch {
    throw new TypeError("signDelivery: the statement is not a report of a delivery");
  }
  return signWith(statement, privateJwk, kid);
}

/**
 * Check a signed report of a delivery. Return { state: "reported", statement }, or
 * { state: "unconfirmed", reason } with reason bad_signature, key_unavailable or wrong_shop.
 * The function does not compare the dates and times: the ledger does. It never throws.
 */
export async function verifyDelivery(envelope, options = {}) {
  try {
    return { state: "reported", statement: await checkSigned(envelope, options ?? {}, checkDeliveryShape) };
  } catch (error) {
    return { state: "unconfirmed", reason: error instanceof Unconfirmed ? error.reason : "bad_signature" };
  }
}

/**
 * Compare the promised delivery date with the reported one, both as YYYY-MM-DD.
 * Return "on_time" for the promised day or an earlier day, or "late".
 */
export function deliveryResult(promisedDate, deliveredOn) {
  return deliveredOn <= promisedDate ? "on_time" : "late";
}

/**
 * Return the earliest date that has not ended in some time zone at this time, as YYYY-MM-DD.
 * The last zone is UTC-12. A delivery for an offer of this time cannot have an earlier date.
 */
export function earliestOpenDate(timeMs) {
  return new Date(timeMs - 12 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * Return true when a checked statement promises a delivery before the day of the offer. The
 * signature is correct, but the promise cannot be true. verifyEnvelope does not check this,
 * because the ledger has its own rule for the delivery date.
 */
export function deliveryBeforeOffer(statement) {
  return statement.kind === "offer" && statement.delivery_date < earliestOpenDate(Date.parse(statement.issued_at));
}

/**
 * Return the latest date that already started in some time zone at this time, as YYYY-MM-DD.
 * The first zone is UTC+14. A real delivery cannot have a later date.
 */
export function latestStartedDate(timeMs) {
  return new Date(timeMs + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
