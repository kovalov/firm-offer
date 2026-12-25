// The promise ledger: /ledger/promises (Task 14).
//
// POST records a signed offer of a shop. The Worker does not trust the browser: it gets
// the shop's public key from the shop's own origin and checks the signature itself
// (verifyEnvelope from shared/offer.js). Only a valid, unexpired offer with kind "offer"
// goes into the ledger. The record has no buyer data: the Worker removes the field city.
// The same shop and ref again gives the first record's id and duplicate: true. When the new
// statement has other terms than the record, the answer also has other_terms: true, and the
// record stays as it is. A shop must not sign other terms with the same ref (OFFER.md).
// The body can also have "answer", the shop's signed answer to a reservation of this offer.
// An answer that gives an outcome (the rule below) sets it in the same request. With such an
// answer the ledger takes the offer also after it expired, for LATE_RECORD_MS: the shop's
// signature shows that the reservation came in time, and only the record is late.
// Only the comparison site gets CORS for POST (COMPARE_ORIGINS).
//
// GET ?shop=<origin> returns the shop's counts and its latest promises. Any site can read
// the ledger, so GET has CORS *. count, kept, broken and overdue count the signed promises
// that are not demo data. demo counts the demo records, and each such promise has demo: true:
// the promises for a demo item (DEMO_ITEMS) and the records that the operator added without
// a signature (worker/seed/demo-outcomes.sql). GET does not show the ref or the
// signature: with the ref, anyone can get the full envelope, city included, from the shop.
// With the signature and the five delivery cities, anyone can find the city by trial.
//
// POST /ledger/answers { answer } takes the shop's signed answer to a reservation
// (signAnswer in shared/offer.js) and sets the stock outcome of the recorded promise:
// - a reservation before expires_at gives "kept";
// - a refusal before expires_at, for any reason except "duplicate", gives "broken";
// - an answer at or after expires_at, or a "duplicate" refusal, gives no outcome.
// A signed "broken" is final. A "broken" with an earlier answered_at replaces a "kept".
// Only the comparison site gets CORS.
//
// POST /ledger/stock-changes { change } takes the shop's signed change of the stock of a demo
// item (signStockChange in shared/offer.js). A visitor makes it in "Shop owner (demo)" on the
// shop's page, and the shop's server sends it. It becomes an entry of the hash chain with the
// source "demo-owner" and changes no count. No page sends it, so its answers
// have no CORS headers.
//
// One visitor can send only some promises and some answers in a minute and in a day
// (shared/write-limit.js). Over a limit the POST gets 429 { error: "too_many_requests" } with
// Retry-After. The count comes before the key request below, so it also limits these requests.
// The two routes for the server of a shop have no limit for a visitor. They send a key request only
// for a promise in the ledger or for a demo item, and at most one in a minute for each shop
// (shop-key-store.js). A report gets the same 429, with at most 60 seconds, while the key
// request runs, after a failed one, and when the last answer did not have its key. A shop in
// SHOP_KEYS needs no request.
//
// POST /ledger/deliveries { report } takes the shop's signed report of a delivery (signDelivery
// in shared/offer.js): the day when the item arrived. It changes no stock outcome. The first
// report is final. The code compares the day with the promised date: "on_time" or "late". The
// date is the word of the shop. A promise of a demo item takes only a report with the source
// "demo-owner", which can have a day in the future. Every other promise takes only the source
// "shop" and a day that already started. The server of the shop sends the report, so the
// answers have no CORS headers.
//
// Each recorded promise, outcome and delivery is also an entry of the hash chain
// (ledger-chain-store.js). GET /ledger/entries gives the entries, GET /ledger/checkpoint
// the signed head of the chain, GET /ledger/key the ledger's public key. All have CORS *.
//
// The key request goes to an address that the caller chooses, so the Worker limits it:
// the shop must be a bare origin on https. A shop on http://127.0.0.1 is allowed only when
// ALLOW_LOCAL_HTTP_SHOPS is "true" (local tests and development). The request follows no
// redirect, stops after KEY_TIMEOUT_MS and reads at most MAX_KEY_BYTES.

import { signCheckpoint } from "../../shared/ledger-chain.js";
import { CLOCK_SKEW_MS, DEMO_OWNER, deliveryResult, earliestOpenDate, latestStartedDate, verifyAnswer, verifyDelivery, verifyEnvelope, verifyStockChange } from "../../shared/offer.js";
import { TOO_MANY_REQUESTS, countWrite } from "../../shared/write-limit.js";
import { readLimited } from "./body.js";
import { log, logLedgerRefusal } from "./call-log.js";
import { appendDelivery, appendOutcome, appendPromise, appendStockChange, chainHead, ensureChain, readEntries } from "./ledger-chain-store.js";
import { contractFields } from "./offer-fields.js";
import { storedKeys } from "./shop-key-store.js";
import { isOverdue, overdueCutoffDate } from "./watchdog-rule.js";

export const LEDGER_PATH = "/ledger/promises";
export const LEDGER_PREFIX = "/ledger/";
const ANSWERS_PATH = "/ledger/answers";
const STOCK_CHANGES_PATH = "/ledger/stock-changes";
const DELIVERIES_PATH = "/ledger/deliveries";
const ENTRIES_PATH = "/ledger/entries";
const CHECKPOINT_PATH = "/ledger/checkpoint";
export const KEY_ROUTE = "/ledger/key";
export const LEDGER_KID = "l1";
const CHECKPOINT_LOG = "firm-offer-ledger";
const MAX_ENTRIES = 500;
// How long after its expiry an offer with a signed answer can still get into the ledger. The
// shop sets the times of the offer and of the answer itself, so without this limit it could
// add promises with old dates at any time.
const LATE_RECORD_MS = 24 * 60 * 60_000;

export const KEY_PATH = "/.well-known/firm-offer-key.json";
const KEY_TIMEOUT_MS = 5_000;
const MAX_KEY_BYTES = 16 * 1024;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_PROMISES = 50;
// An Ed25519 signature has 64 bytes: 86 characters of base64url without padding.
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{86}$/;
// The statement fields of the offer contract that the ledger keeps. It does not keep city
// and any other field that a shop adds, also inside item, price and alternative.
const STORED_FIELDS = ["v", "kind", "ref", "shop", "item", "price", "delivery_date", "issued_at", "expires_at", "alternative"];

function list(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function json(status, body, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

function writeCors(request, env) {
  const origin = request.headers.get("Origin");
  const headers = { Vary: "Origin" };
  if (origin && list(env.COMPARE_ORIGINS).includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

const READ_CORS = { "Access-Control-Allow-Origin": "*" };

/**
 * Return the origin when the text is a bare origin, such as https://shop.example.
 * Return null for a path, a query, user data or a text that is not a URL.
 */
function bareOrigin(text) {
  if (typeof text !== "string") return null;
  try {
    const url = new URL(text);
    return url.origin === text ? url : null;
  } catch {
    return null;
  }
}

/**
 * Return the key address for a shop origin, or null when the Worker must not call it.
 */
function keyUrl(shop, env) {
  const url = bareOrigin(shop);
  if (!url) return null;
  const local = env.ALLOW_LOCAL_HTTP_SHOPS === "true" && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) return null;
  return new URL(KEY_PATH, url).href;
}

/**
 * Return the JWK Set that SHOP_KEYS pins for a shop origin, or null when the shop has no
 * pinned key. SHOP_KEYS is a JSON object: { "<shop origin>": { "keys": [ <public JWK> ] } }.
 *
 * On production the Worker runs behind the Pages Functions of the comparison site. In that
 * path its request for the key of another *.pages.dev site of the same account fails (the
 * same request straight to the Worker works). So the keys of the demo shops are pinned. A pinned key is the only key of its shop: the Worker does
 * not get the shop's key from the shop's site. A new key of such a shop needs a new SHOP_KEYS.
 */
function pinnedKeys(shop, env) {
  const value = env.SHOP_KEYS;
  if (value === undefined || value === "") return null;
  let map;
  try {
    map = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    log("ledger_shop_keys_invalid");
    return null;
  }
  if (!isPlainObject(map) || !Object.hasOwn(map, shop)) return null;
  const keys = map[shop];
  if (isPlainObject(keys) && Array.isArray(keys.keys)) return keys;
  log("ledger_shop_keys_invalid", { shop });
  return null;
}

/**
 * Get the shop's JWK Set. Return null when the key is not available.
 */
async function fetchKeys(url) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(KEY_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    const text = await readLimited(response.body, MAX_KEY_BYTES);
    return text === null ? null : JSON.parse(text);
  } catch (error) {
    log("ledger_key_fetch_failed", { url, message: String(error?.message ?? error) });
    return null;
  }
}

/**
 * Get the keys of a shop: the pinned keys, or else the keys that the shop publishes. The
 * ledger and the MCP tool verify_offer (mcp.js) use the same limits for the key request.
 *
 * :param shop: The shop origin that the caller gave.
 * :param env: The Worker environment with SHOP_KEYS and ALLOW_LOCAL_HTTP_SHOPS.
 * :param countRequest: Optional. It runs before a key request and returns null, or the number of
 *   seconds to wait when the caller is over a limit. Then the Worker sends no request.
 * :returns: { allowed, pinned, keys, wait }. allowed is false when the Worker must not call this
 *   address. keys is the JWK Set, or null when it is not available. wait is the result of
 *   countRequest.
 */
export async function shopKeys(shop, env, countRequest = async () => null) {
  const pinned = pinnedKeys(shop, env);
  if (pinned) return { allowed: true, pinned: true, keys: pinned, wait: null };
  const url = keyUrl(shop, env);
  const wait = url ? await countRequest() : null;
  return { allowed: url !== null, pinned: false, keys: url && wait === null ? await fetchKeys(url) : null, wait };
}

/**
 * True when the text has the form of an Ed25519 signature. It needs no key.
 */
export function isSignatureText(value) {
  return typeof value === "string" && SIGNATURE_TEXT.test(value);
}

/**
 * Read a JSON body of at most MAX_BODY_BYTES with an object in the field "name".
 * Return { value, body } or { refusal: Response }.
 */
async function readEnvelope(request, cors, name) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) return { refusal: json(415, { error: "unsupported_media_type" }, cors) };
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) {
    return { refusal: json(413, { error: "payload_too_large" }, cors) };
  }
  const text = await readLimited(request.body, MAX_BODY_BYTES);
  if (text === null) return { refusal: json(413, { error: "payload_too_large" }, cors) };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { refusal: json(400, { error: "bad_request" }, cors) };
  }
  if (!isPlainObject(body) || !isPlainObject(body[name])) return { refusal: json(400, { error: "bad_request" }, cors) };
  return { value: body[name], body };
}

/**
 * Check the parts of a signed envelope that need no key, then get the key of the shop that
 * the statement names. Return { keys, shop } or { refusal: Response }.
 *
 * beforeRequest gets the statement, which nobody checked yet. It can return a refusal, and then
 * the Worker sends no key request. getKeys(shop, kid) returns { keys, wait }, as shopKeys does.
 */
async function shopKeysFor(envelope, env, cors, { beforeRequest = async () => null, getKeys = (shop) => shopKeys(shop, env) } = {}) {
  const shop = isPlainObject(envelope.statement) ? envelope.statement.shop : undefined;
  if (typeof shop !== "string" || typeof envelope.kid !== "string" || !isSignatureText(envelope.signature)) {
    return { refusal: json(422, { error: "bad_signature" }, cors) };
  }
  const refusal = await beforeRequest(envelope.statement);
  if (refusal) return { refusal };
  const { keys, wait } = await getKeys(shop, envelope.kid);
  if (typeof wait === "number") return { refusal: tooManyRequests(wait, cors) };
  if (!keys) return { refusal: json(422, { error: "key_unavailable" }, cors) };
  return { keys, shop };
}

/**
 * Check the shop's answer that came together with an offer. The caller checked the signature
 * of the offer. Return the statement of the answer when it gives an outcome for this offer,
 * or null.
 */
async function answerFor(answer, offer, { keys, shop, now }) {
  if (!isPlainObject(answer)) return null;
  const result = await verifyAnswer(answer, { keys, expectedShop: shop });
  if (result.state !== "answered" || result.statement.ref !== offer.ref) return null;
  return givesOutcome(result.statement, offer, now) ? result.statement : null;
}

/**
 * Count one write of the visitor. Return the 429 answer when the visitor is over a limit, or null.
 */
async function overWriteLimit(request, env, cors, action) {
  const wait = await countWrite(env, request, action, new Date());
  return wait === null ? null : tooManyRequests(wait, cors);
}

function tooManyRequests(wait, cors) {
  return json(429, { error: TOO_MANY_REQUESTS }, { ...cors, "Retry-After": String(wait) });
}

/**
 * Return the options of shopKeysFor for a route that the server of a shop calls. It has no limit for
 * an address, because the servers of several shops can have the same one. The limit is on the key
 * requests for each shop (shop-key-store.js). waitUntil keeps the key request alive when the sender
 * closes the connection, so a false report cannot leave the store without the answer.
 */
function shopRoute(env, ctx, beforeRequest) {
  const getKeys = async (shop, kid) => {
    const pinned = pinnedKeys(shop, env);
    const url = keyUrl(shop, env);
    if (pinned || !url) return { keys: pinned, wait: null };
    const found = storedKeys(env, { shop, kid, request: () => fetchKeys(url), requestMs: KEY_TIMEOUT_MS });
    ctx.waitUntil(found);
    return found;
  };
  return { beforeRequest, getKeys };
}

async function recordPromise(request, env) {
  const cors = writeCors(request, env);
  const read = await readEnvelope(request, cors, "envelope");
  if (read.refusal) return read.refusal;
  const envelope = read.value;
  const refusal = await overWriteLimit(request, env, cors, "promises");
  if (refusal) return refusal;

  // The key comes from the shop that the statement names. The signature check below
  // proves that this shop signed the statement. Before the key request, the Worker does the
  // checks that need no key, so that an envelope without a signature sends no request.
  const found = await shopKeysFor(envelope, env, cors);
  if (found.refusal) return found.refusal;
  const { keys, shop } = found;

  const now = new Date();
  let result = await verifyEnvelope(envelope, { keys, expectedShop: shop, now });
  // "expired" means that every other check passed (shared/offer.js).
  const expired = result.state === "unconfirmed" && result.reason === "expired";
  const answer = result.state === "confirmed" || expired ? await answerFor(read.body.answer, envelope.statement, { keys, shop, now }) : null;
  if (expired && answer && now.getTime() < Date.parse(envelope.statement.expires_at) + LATE_RECORD_MS) {
    // Check the offer at the time of the shop's answer, when it was still valid. A refusal can
    // be from before the time in the offer (answerTimeOk). Then use the time in the offer.
    const validAt = Math.max(Date.parse(answer.answered_at), Date.parse(envelope.statement.issued_at));
    result = await verifyEnvelope(envelope, { keys, expectedShop: shop, now: new Date(validAt) });
  }
  if (result.reason === "not_yet_valid") return json(422, { error: "bad_offer_time" }, cors);
  if (result.state === "unconfirmed") return json(422, { error: result.reason }, cors);
  if (result.state !== "confirmed") return json(422, { error: "out_of_stock" }, cors);
  // Without an outcome, the watchdog would have to mark a new promise at once.
  if (!answer && isOverdue(result.statement.delivery_date, now.getTime())) {
    const known = await env.DB.prepare("SELECT id FROM promises WHERE shop = ?1 AND ref = ?2").bind(shop, result.statement.ref).first();
    if (!known) return json(422, { error: "delivery_date_passed" }, cors);
  }

  const statement = contractFields(result.statement, STORED_FIELDS);
  const stored = await appendPromise(env, {
    demo: demoItems(env).has(`${statement.shop}#${statement.item.id}`),
    shop: statement.shop,
    ref: statement.ref,
    statement,
    signature: envelope.signature,
    recordedAt: new Date().toISOString(),
  });
  if (!stored.duplicate) log("ledger_promise_recorded", { shop: statement.shop, id: stored.id, late: expired });
  // Set the outcome also for a duplicate: an earlier request can have stopped after the promise.
  // The recorded statement decides. If the shop signed the same ref again with a later end, a
  // late answer must not count.
  const promise = stored.duplicate ? stored.statement : statement;
  const set = answer && givesOutcome(answer, promise, now) ? await setOutcome(env, stored.id, promise, answer, read.body.answer) : {};
  if (stored.duplicate) {
    const otherTerms = termsOf(stored.statement) !== termsOf(statement);
    if (otherTerms) log("ledger_ref_with_other_terms", { shop: statement.shop, id: stored.id });
    return json(200, { id: stored.id, duplicate: true, ...(otherTerms ? { other_terms: true } : {}), ...set }, cors);
  }
  return json(201, { id: stored.id, ...set }, cors);
}

/**
 * Return the stock outcome that a verified answer gives for a promise, or null.
 */
function outcomeFor(answer, promise) {
  if (Date.parse(answer.answered_at) >= Date.parse(promise.expires_at)) return null;
  if (answer.kind === "reservation") return "kept";
  return answer.reason === "duplicate" ? null : "broken";
}

/**
 * Return true when the time of an answer is not in the future, and a reservation is not from
 * before its offer (CLOCK_SKEW_MS). A refusal can be from before the time in the offer: only the
 * shop makes the ref and sets both times, so it cannot avoid "broken" with a later issued_at.
 */
function answerTimeOk(answer, promise, now) {
  const answeredAt = Date.parse(answer.answered_at);
  if (answeredAt > now.getTime() + CLOCK_SKEW_MS) return false;
  return answer.kind === "reservation_refused" || answeredAt >= Date.parse(promise.issued_at) - CLOCK_SKEW_MS;
}

/**
 * Return the terms that a shop must not change under one ref (OFFER.md, section 1), as text to
 * compare. issued_at and the title are not terms. The ledger keeps no city, so it cannot see
 * another city.
 */
function termsOf({ item, price, delivery_date, expires_at }) {
  return JSON.stringify([item?.id, price?.amount_minor, price?.currency, delivery_date, Date.parse(expires_at)]);
}

/** Return true when a verified answer came in the time of the promise and gives an outcome. */
function givesOutcome(answer, promise, now) {
  return answerTimeOk(answer, promise, now) && outcomeFor(answer, promise) !== null;
}

/**
 * Set the outcome of a promise from a verified answer that gives one. Return { outcome, changed }.
 */
async function setOutcome(env, promiseId, promise, statement, envelope) {
  // The ledger keeps the answer as the shop signed it, without other fields of the request,
  // so its hash is the same as the hash of the buyer's and the shop's copy.
  const { outcome, changed } = await appendOutcome(env, {
    promiseId,
    outcome: outcomeFor(statement, promise),
    source: "signed_answer",
    at: statement.answered_at,
    evidence: { statement, signature: envelope.signature, kid: envelope.kid },
  });
  return { outcome, changed };
}

async function recordAnswer(request, env) {
  const cors = writeCors(request, env);
  const read = await readEnvelope(request, cors, "answer");
  if (read.refusal) return read.refusal;
  const answer = read.value;
  const refusal = await overWriteLimit(request, env, cors, "answers");
  if (refusal) return refusal;
  const found = await shopKeysFor(answer, env, cors);
  if (found.refusal) return found.refusal;
  const result = await verifyAnswer(answer, { keys: found.keys, expectedShop: found.shop });
  if (result.state !== "answered") return json(422, { error: result.reason }, cors);
  const { statement } = result;

  const row = await env.DB.prepare("SELECT id, statement, outcome FROM promises WHERE shop = ?1 AND ref = ?2")
    .bind(statement.shop, statement.ref)
    .first();
  if (!row) return json(404, { error: "promise_not_found" }, cors);
  const promise = JSON.parse(row.statement);
  if (!answerTimeOk(statement, promise, new Date())) return json(422, { error: "bad_answer_time" }, cors);
  if (outcomeFor(statement, promise) === null) return json(200, { id: row.id, outcome: row.outcome, changed: false }, cors);
  return json(200, { id: row.id, ...(await setOutcome(env, row.id, promise, statement, answer)) }, cors);
}

async function recordStockChange(request, env, ctx) {
  const read = await readEnvelope(request, {}, "change");
  if (read.refusal) return read.refusal;
  const checkItem = async ({ shop, item_id }) =>
    typeof item_id === "string" && demoItems(env).has(`${shop}#${item_id}`) ? null : json(422, { error: "not_a_demo_item" });
  const found = await shopKeysFor(read.value, env, {}, shopRoute(env, ctx, checkItem));
  if (found.refusal) return found.refusal;
  const result = await verifyStockChange(read.value, { keys: found.keys, expectedShop: found.shop });
  if (result.state !== "changed") return json(422, { error: result.reason });
  const { statement } = result;
  if (Math.abs(Date.parse(statement.changed_at) - Date.now()) > CLOCK_SKEW_MS) return json(422, { error: "bad_change_time" });
  // Keep only the signed envelope, without other fields of the request, as for an answer.
  const { seq, duplicate } = await appendStockChange(env, { statement, signature: read.value.signature, kid: read.value.kid });
  return duplicate ? json(200, { seq, duplicate: true }) : json(201, { seq });
}

/**
 * Return the error code when the ledger cannot take this report for this promise, or null.
 */
function deliveryRefusal(report, promise, now) {
  const { signature, demo, statement } = promise;
  // A record that the operator added has no signed offer behind it.
  if (signature === "") return "not_a_signed_promise";
  if (report.source !== (demo ? DEMO_OWNER : "shop")) return "wrong_source";
  const reportedAt = Date.parse(report.reported_at);
  const issuedAt = Date.parse(statement.issued_at);
  if (reportedAt > now + CLOCK_SKEW_MS || reportedAt < issuedAt) return "bad_report_time";
  // The day of the offer in the last time zone (UTC-12) is the first possible day.
  const firstDate = earliestOpenDate(issuedAt);
  if (report.delivered_on < firstDate) return "bad_delivery_date";
  // Only a demo item can have a delivery in the future: a visitor chooses its day.
  if (!demo && report.delivered_on > latestStartedDate(now)) return "bad_delivery_date";
  return null;
}

async function recordDelivery(request, env, ctx) {
  const read = await readEnvelope(request, {}, "report");
  if (read.refusal) return read.refusal;
  let row = null;
  const findPromise = async ({ shop, ref }) => {
    if (typeof ref === "string") {
      row = await env.DB.prepare("SELECT id, statement, signature, demo FROM promises WHERE shop = ?1 AND ref = ?2").bind(shop, ref).first();
    }
    return row ? null : json(404, { error: "promise_not_found" });
  };
  const found = await shopKeysFor(read.value, env, {}, shopRoute(env, ctx, findPromise));
  if (found.refusal) return found.refusal;
  const result = await verifyDelivery(read.value, { keys: found.keys, expectedShop: found.shop });
  if (result.state !== "reported") return json(422, { error: result.reason });
  const { statement } = result;

  const promise = { signature: row.signature, demo: row.demo === 1, statement: JSON.parse(row.statement) };
  const refusal = deliveryRefusal(statement, promise, Date.now());
  if (refusal) return json(422, { error: refusal });
  // Keep only the signed envelope, without other fields of the request, as for an answer.
  const stored = await appendDelivery(env, {
    promiseId: row.id,
    report: { statement, signature: read.value.signature, kid: read.value.kid },
  });
  return json(stored.changed ? 201 : 200, {
    id: row.id,
    seq: stored.seq,
    delivered_on: stored.deliveredOn,
    result: deliveryResult(promise.statement.delivery_date, stored.deliveredOn),
    changed: stored.changed,
  });
}

/**
 * Return the demo items of DEMO_ITEMS as a set of "<shop origin>#<item id>". A promise for
 * such an item is a demo record: the page, the API, MCP and A2A count it and its outcome
 * apart from the other signed promises. The outcome still comes from the shop's signed answer.
 */
function demoItems(env) {
  const items = new Set();
  for (const entry of list(env.DEMO_ITEMS)) {
    const [origin, item, ...rest] = entry.split("#");
    // The origin must be a bare origin, exactly as a signed statement names its shop.
    if (bareOrigin(origin) && item && rest.length === 0) items.add(`${origin}#${item}`);
    else log("ledger_demo_item_ignored", { entry });
  }
  return items;
}

function ledgerKey(env) {
  try {
    const jwk = JSON.parse(env.LEDGER_SIGNING_JWK ?? "");
    if (jwk?.kty === "OKP" && jwk.crv === "Ed25519" && typeof jwk.x === "string" && typeof jwk.d === "string") return jwk;
  } catch {
    // The secret is missing or is not JSON.
  }
  return null;
}

async function readCheckpoint(env) {
  const jwk = ledgerKey(env);
  if (!jwk) return json(503, { error: "checkpoint_unavailable" }, READ_CORS);
  await ensureChain(env);
  const head = await chainHead(env);
  const statement = {
    v: 1,
    kind: "ledger_checkpoint",
    log: CHECKPOINT_LOG,
    size: head.seq,
    head: head.hash,
    issued_at: new Date().toISOString(),
  };
  return json(200, await signCheckpoint(statement, jwk, LEDGER_KID), READ_CORS);
}

function readKey(env) {
  const jwk = ledgerKey(env);
  if (!jwk) return json(503, { error: "checkpoint_unavailable" }, READ_CORS);
  return json(200, { keys: [{ kid: LEDGER_KID, kty: jwk.kty, crv: jwk.crv, x: jwk.x }] }, { ...READ_CORS, "Cache-Control": "public, max-age=300" });
}

function count(value, fallback, max) {
  const number = Number(value ?? fallback);
  return Number.isSafeInteger(number) && number >= 0 ? Math.min(number, max) : fallback;
}

async function readChain(request, env) {
  const params = new URL(request.url).searchParams;
  const after = count(params.get("after"), 0, Number.MAX_SAFE_INTEGER);
  const limit = Math.max(1, count(params.get("limit"), MAX_ENTRIES, MAX_ENTRIES));
  return json(200, await readEntries(env, after, limit), READ_CORS);
}

/**
 * Return the time of the last watchdog run, or null. The query is apart from the ledger
 * reads: before migration 0004 the table does not exist, and the ledger must still answer.
 */
async function lastWatchdogRun(env) {
  try {
    const row = await env.DB.prepare("SELECT last_run_at FROM watchdog_runs WHERE id = 1").first();
    return row?.last_run_at ?? null;
  } catch (error) {
    log("watchdog_runs_unavailable", { message: String(error?.message ?? error) });
    return null;
  }
}

/**
 * Read the counts and the latest promises of one shop. The GET route and the MCP tool
 * get_shop_promises (mcp.js) give the same answer.
 *
 * :param env: The Worker environment with DB.
 * :param shop: The shop origin, such as https://voltaudio-shop.pages.dev.
 * :returns: { shop, count, kept, broken, overdue, demo: { count, kept, broken },
 *   delivery: { on_time, late, demo: { on_time, late } }, watchdog: { last_run_at, waiting },
 *   promises }, or null when shop is not a bare origin. Each promise has demo, outcome_source and delivery:
 *   { delivered_on, result, source, reported_at }, or null when the shop reported no delivery.
 *   overdue does not count a promise with a delivery.
 *   watchdog.last_run_at is the time of the last watchdog run that ended without an error (watchdog.js),
 *   or null. watchdog.waiting counts the signed promises of this shop whose delivery date is over
 *   now, without an outcome, a reported delivery or a mark. So a full queue of the watchdog
 *   does not hide them.
 */
export async function shopPromises(env, shop) {
  if (!bareOrigin(shop)) return null;
  const [counts, latest] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COALESCE(SUM(demo = 0), 0) AS count,
              COALESCE(SUM(demo = 0 AND outcome = 'kept'), 0) AS kept,
              COALESCE(SUM(demo = 0 AND outcome = 'broken'), 0) AS broken,
              COALESCE(SUM(demo = 0 AND outcome = 'overdue_unknown' AND delivered_on IS NULL), 0) AS overdue,
              COALESCE(SUM(demo = 1), 0) AS demo_count,
              COALESCE(SUM(demo = 1 AND outcome = 'kept'), 0) AS demo_kept,
              COALESCE(SUM(demo = 1 AND outcome = 'broken'), 0) AS demo_broken,
              COALESCE(SUM(demo = 0 AND delivered_on <= json_extract(statement, '$.delivery_date')), 0) AS on_time,
              COALESCE(SUM(demo = 0 AND delivered_on > json_extract(statement, '$.delivery_date')), 0) AS late,
              COALESCE(SUM(demo = 1 AND delivered_on <= json_extract(statement, '$.delivery_date')), 0) AS demo_on_time,
              COALESCE(SUM(demo = 1 AND delivered_on > json_extract(statement, '$.delivery_date')), 0) AS demo_late,
              COALESCE(SUM(demo = 0 AND outcome IS NULL AND delivered_on IS NULL AND json_extract(statement, '$.delivery_date') <= ?2), 0) AS waiting
       FROM promises WHERE shop = ?1`,
    ).bind(shop, overdueCutoffDate(Date.now())),
    env.DB.prepare(
      `SELECT id, statement, recorded_at, demo, outcome, outcome_source, delivered_on, delivery_source, delivery_reported_at FROM promises WHERE shop = ?1 ORDER BY id DESC LIMIT ${MAX_PROMISES}`,
    ).bind(shop),
  ]);
  const { count, kept, broken, overdue, demo_count, demo_kept, demo_broken, on_time, late, demo_on_time, demo_late, waiting } = counts.results[0];
  const promises = latest.results.map((row) => {
    const statement = JSON.parse(row.statement);
    return {
      id: row.id,
      item: statement.item,
      price: statement.price,
      delivery_date: statement.delivery_date,
      issued_at: statement.issued_at,
      expires_at: statement.expires_at,
      recorded_at: row.recorded_at,
      demo: row.demo === 1,
      outcome: row.outcome,
      outcome_source: row.outcome_source,
      delivery:
        row.delivered_on === null
          ? null
          : {
              delivered_on: row.delivered_on,
              result: deliveryResult(statement.delivery_date, row.delivered_on),
              source: row.delivery_source,
              reported_at: row.delivery_reported_at,
            },
    };
  });
  const watchdog = { last_run_at: await lastWatchdogRun(env), waiting };
  return {
    shop,
    count,
    kept,
    broken,
    overdue,
    demo: { count: demo_count, kept: demo_kept, broken: demo_broken },
    delivery: { on_time, late, demo: { on_time: demo_on_time, late: demo_late } },
    watchdog,
    promises,
  };
}

async function readPromises(request, env) {
  const answer = await shopPromises(env, new URL(request.url).searchParams.get("shop"));
  if (!answer) return json(400, { error: "bad_request" }, READ_CORS);
  return json(200, answer, READ_CORS);
}

const READ_ROUTES = {
  [LEDGER_PATH]: readPromises,
  [ENTRIES_PATH]: readChain,
  [CHECKPOINT_PATH]: (request, env) => readCheckpoint(env),
  [KEY_ROUTE]: (request, env) => readKey(env),
};
const WRITE_ROUTES = {
  [LEDGER_PATH]: recordPromise,
  [ANSWERS_PATH]: recordAnswer,
  [STOCK_CHANGES_PATH]: recordStockChange,
  [DELIVERIES_PATH]: recordDelivery,
};

/**
 * Handle OPTIONS, GET and POST on the paths under /ledger/.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment: DB, COMPARE_ORIGINS, ALLOW_LOCAL_HTTP_SHOPS and the
 *   secret LEDGER_SIGNING_JWK.
 * :returns: The JSON reply.
 */
export async function handleLedger(request, env, ctx) {
  const { pathname } = new URL(request.url);
  const known = Object.hasOwn(READ_ROUTES, pathname) || Object.hasOwn(WRITE_ROUTES, pathname);
  const response = known ? await route(request, env, ctx, pathname) : json(404, { error: "not_found" }, READ_CORS);
  await logLedgerRefusal(request.method, known ? pathname : "other", response);
  return response;
}

async function route(request, env, ctx, pathname) {
  // A GET, and a preflight for a GET, are open to every origin. POST is for the comparison site only.
  const isRead =
    request.method === "GET" ||
    (request.method === "OPTIONS" && request.headers.get("Access-Control-Request-Method") === "GET");
  const cors = isRead ? READ_CORS : writeCors(request, env);
  try {
    if (request.method === "OPTIONS") {
      // A read preflight allows GET only, with any request header: the ledger uses no credentials.
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Allow-Methods": isRead ? "GET, OPTIONS" : "POST, OPTIONS",
          "Access-Control-Allow-Headers": isRead ? "*" : "Content-Type",
          "Access-Control-Max-Age": "86400",
          Vary: "Origin, Access-Control-Request-Method",
        },
      });
    }
    const allowed = [READ_ROUTES[pathname] && "GET", WRITE_ROUTES[pathname] && "POST", "OPTIONS"].filter(Boolean).join(", ");
    if (isRead && READ_ROUTES[pathname]) return await READ_ROUTES[pathname](request, env);
    if (request.method === "POST" && WRITE_ROUTES[pathname]) return await WRITE_ROUTES[pathname](request, env, ctx);
    return json(405, { error: "method_not_allowed" }, { ...cors, Allow: allowed });
  } catch (error) {
    log("ledger_error", { method: request.method, message: String(error?.message ?? error) });
    return json(503, { error: "ledger_unavailable" }, cors);
  }
}
