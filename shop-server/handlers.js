// The HTTP handlers of a signing shop. Pages Functions of each signing shop call them.
//
// The environment (env) gives:
//   DB                 the D1 database (shop-server/schema.sql)
//   OFFER_SIGNING_JWK  the private Ed25519 key as JWK JSON (a secret)
//   SHOP_ORIGIN        the shop's own origin, which goes into each signed statement
//   OFFER_TTL_MINUTES  how long an offer stays valid (default 30)
//   RESERVATION_HOLD_MINUTES  how long a reservation holds one unit (default 15)
//   RESERVATIONS_PER_VISITOR  how many units one visitor can hold at the same time (default 5)
//   VISITOR_WRITES_PER_MINUTE, VISITOR_WRITES_PER_DAY  how many offers one visitor can ask for
//                      (default 30 and 300, shared/write-limit.js)
//   TEST_CLOCK         "1" only in tests: the x-test-now header then sets the time
//   LEDGER             optional: the service binding to the ledger Worker (handleDemoStock, handleDemoDelivery)
//
// Business endpoints send no CORS headers: only the shop's own bridge, on the same
// origin, calls them. Only the public key file sends "Access-Control-Allow-Origin: *".

import { DEMO_OWNER, DEMO_STOCK_LEVELS, OFFER_TERMS, deliveryResult, signAnswer, signDelivery, signStatement, signStockChange } from "../shared/offer.js";
import { newRef, REF_PATTERN } from "../shared/ref.js";
import { visitorOfDay } from "../shared/visitor-key.js";
import { TOO_MANY_REQUESTS, countWrite } from "../shared/write-limit.js";

export const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];
export const KEY_ID = "k1";
const DEFAULT_TTL_MINUTES = 30;
const DEFAULT_HOLD_MINUTES = 15;
// One visitor cannot hold the whole stock of an item. The "last unit" scenario of README.md
// needs one hold for each run, and a judge can try several offers.
const DEFAULT_RESERVATIONS_PER_VISITOR = 5;
const MAX_QUERY_LENGTH = 200;
const MAX_BODY_BYTES = 4096;
const REF_ATTEMPTS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
// The limits of "Shop owner (demo)": for one visitor and for all visitors together. The stored
// visitor is a hash that changes at 00:00 UTC, so the two visitor limits start again then.
const DEMO_LIMITS = { visitorMinute: 5, visitorDay: 40, allMinute: 20, allDay: 500 };
const LEDGER_TIMEOUT_MS = 5_000;
// The days after the promised date that a visitor can choose for the delivery of a demo item.
const DEMO_DAYS_LATE = [0, 2];
// The shop removes an offer that nobody reserved this many days after it signed it. Each new
// offer removes at most REMOVE_OLD_LIMIT old offers, so no request has much more work.
const OFFER_KEEP_DAYS = 30;
const REMOVE_OLD_LIMIT = 20;

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function error(status, code) {
  return json({ error: code }, status);
}

/**
 * A fault in the server's own setup, such as a missing secret. The message never
 * contains the value of a secret.
 */
class SetupError extends Error {}

function readPrivateJwk(env) {
  let jwk;
  try {
    jwk = JSON.parse(env.OFFER_SIGNING_JWK);
  } catch {
    throw new SetupError("OFFER_SIGNING_JWK is missing or is not JSON.");
  }
  if (jwk?.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || typeof jwk.d !== "string") {
    throw new SetupError("OFFER_SIGNING_JWK is not a private Ed25519 JWK.");
  }
  return jwk;
}

function positiveInteger(value, fallback) {
  const number = Number(value ?? fallback);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function ttlMinutes(env) {
  return positiveInteger(env.OFFER_TTL_MINUTES, DEFAULT_TTL_MINUTES);
}

function holdMinutes(env) {
  return positiveInteger(env.RESERVATION_HOLD_MINUTES, DEFAULT_HOLD_MINUTES);
}

function reservationsPerVisitor(env) {
  return positiveInteger(env.RESERVATIONS_PER_VISITOR, DEFAULT_RESERVATIONS_PER_VISITOR);
}

/**
 * Return the time of the request. Only when TEST_CLOCK is "1" does the x-test-now header
 * set it, so tests do not wait. In production the header has no effect.
 */
export function requestTime(request, env) {
  if (env.TEST_CLOCK === "1") {
    const header = request.headers.get("x-test-now");
    const time = header === null ? NaN : Date.parse(header);
    if (Number.isFinite(time)) return new Date(time);
  }
  return new Date();
}

/**
 * HELD_UNITS is the SQL expression for the units of the item in the current row of "items"
 * that reservations hold now. AVAILABLE_STOCK is the stock minus these units, never below 0.
 * A reservation holds a unit from its created_at until created_at plus the hold time.
 * Parameter ?1 is the start of the hold window (now minus the hold time), as an ISO time.
 *
 * The window has no upper end. Each request has its own time, and a request that started
 * earlier can write after a request that started later. Its check must count that hold too.
 */
const HELD_UNITS = `(
  SELECT COUNT(*) FROM reservations
  JOIN offers ON offers.ref = reservations.ref
  WHERE json_extract(offers.envelope, '$.statement.item.id') = items.id
    AND reservations.created_at > ?1)`;
const AVAILABLE_STOCK = `MAX(0, items.stock - ${HELD_UNITS})`;

/**
 * VISITOR_HOLDS is the SQL expression for the units that one visitor holds now, for all items.
 * Parameter ?1 is the start of the hold window, as in HELD_UNITS. Parameter ?2 is the visitor
 * (visitorOfDay). A stock change of a demo item ends its holds, so they do not count here.
 */
const VISITOR_HOLDS = `(
  SELECT COUNT(*) FROM reservation_visitors
  JOIN reservations ON reservations.id = reservation_visitors.reservation_id
  WHERE reservation_visitors.visitor = ?2 AND reservations.created_at > ?1)`;

function holdStart(env, now) {
  return new Date(now.getTime() - holdMinutes(env) * 60_000).toISOString();
}

/**
 * Return letters and digits only, in lower case, so "SX-200" and "sx200" match.
 */
function fold(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function rowToItem(row) {
  return { id: row.id, title: row.title, price_eur: row.price_minor / 100, stock: row.stock };
}

/**
 * GET /api/items?q=<text>
 *
 * Return { items: [{ id, title, price_eur, stock }] }. Without q, return the whole
 * catalog. With q, return the items whose title or id contains at least one word of q
 * (2 characters or more), the best match first.
 */
export async function handleItems(request, env, now = new Date()) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (q.length > MAX_QUERY_LENGTH) return error(400, "query_too_long");
  const { results } = await env.DB.prepare(`SELECT id, title, price_minor, ${AVAILABLE_STOCK} AS stock FROM items ORDER BY title`)
    .bind(holdStart(env, now))
    .all();
  const items = results.map(rowToItem);
  const words = q.split(/\s+/).map(fold).filter((word) => word.length >= 2);
  if (words.length === 0) return json({ items: q.trim() === "" ? items : [] });
  const scored = items
    .map((item) => {
      const text = fold(`${item.title} ${item.id}`);
      return { item, score: words.filter((word) => text.includes(word)).length };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return json({ items: scored.map((entry) => entry.item) });
}

/**
 * Read and check a JSON body that must have exactly these keys, each a string. types names
 * the keys with another type, such as { stock: "number" }. Return the body, or { refusal: Response } for a bad request.
 *
 * The request must have the JSON content type. A browser then sends a CORS preflight
 * before a POST from another origin, and the preflight fails, because these endpoints
 * send no CORS headers. So another site's page cannot make offers or reservations
 * through a visitor.
 */
async function readJsonBody(request, keys, types = {}) {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { refusal: error(415, "json_required") };
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return { refusal: error(413, "body_too_large") };
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return { refusal: error(413, "body_too_large") };
  const bad = { refusal: error(400, "bad_request") };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return bad;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return bad;
  const found = Object.keys(body).sort();
  const wanted = [...keys].sort();
  if (found.length !== wanted.length || found.some((key, index) => key !== wanted[index])) return bad;
  if (wanted.some((key) => typeof body[key] !== (types[key] ?? "string"))) return bad;
  return body;
}

/**
 * Return the delivery date: the UTC date of now plus the given days, as "YYYY-MM-DD".
 */
function deliveryDate(now, days) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Build the statement for one item and city from the live stock. Read only.
 */
function shopOrigin(env) {
  if (typeof env.SHOP_ORIGIN !== "string" || !/^https?:\/\/[^/]+$/.test(env.SHOP_ORIGIN)) {
    throw new SetupError("SHOP_ORIGIN is missing or is not an origin.");
  }
  return env.SHOP_ORIGIN;
}

async function buildStatement(env, row, city, ref, now) {
  // row.stock is the available stock (AVAILABLE_STOCK).
  shopOrigin(env);
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMinutes(env) * 60_000).toISOString();
  const base = {
    v: 1,
    ref,
    shop: env.SHOP_ORIGIN,
    item: { id: row.id, title: row.title },
    city,
    issued_at: issuedAt,
    expires_at: expiresAt,
  };
  if (row.stock > 0) {
    const days = JSON.parse(row.delivery_days)[city];
    if (!Number.isSafeInteger(days) || days < 0) throw new Error(`Item ${row.id} has no delivery days for ${city}.`);
    return {
      ...base,
      kind: "offer",
      price: { amount_minor: row.price_minor, currency: "EUR" },
      delivery_date: deliveryDate(now, days),
      alternative: null,
    };
  }
  // An alternative is given only when it is in stock now.
  let alternative = null;
  if (row.alternative_id) {
    const other = await env.DB.prepare(`SELECT id, title FROM items WHERE id = ?2 AND ${AVAILABLE_STOCK} > 0`)
      .bind(holdStart(env, now), row.alternative_id)
      .first();
    if (other) alternative = { id: other.id, title: other.title };
  }
  return { ...base, kind: "out_of_stock", price: null, delivery_date: null, alternative };
}

/**
 * Read and check the body { item_id, city } of an offer request, and read the item row
 * with its available stock. Return { row, city }, or { refusal: Response } for a bad
 * request.
 */
async function readOfferRequest(request, env, now) {
  const body = await readJsonBody(request, ["item_id", "city"]);
  if (body.refusal) return body;
  if (!CITIES.includes(body.city)) return { refusal: error(400, "unknown_city") };
  const row = await env.DB.prepare(
    `SELECT id, title, price_minor, ${AVAILABLE_STOCK} AS stock, delivery_days, alternative_id FROM items WHERE id = ?2`,
  )
    .bind(holdStart(env, now), body.item_id)
    .first();
  if (!row) return { refusal: error(400, "unknown_item") };
  return { row, city: body.city };
}

/**
 * Count one offer request of the visitor. Return the 429 answer when the visitor is over a
 * limit (shared/write-limit.js), or null.
 */
async function overWriteLimit(request, env, action, now) {
  const wait = await countWrite(env, request, action, now);
  return wait === null ? null : json({ error: TOO_MANY_REQUESTS }, 429, { "retry-after": String(wait) });
}

/** Remove the oldest offers from before ?1 without a reservation, at most ?2 of them. */
const REMOVE_OLD_OFFERS = `
  DELETE FROM offers WHERE ref IN (
    SELECT old.ref FROM offers AS old
    WHERE old.created_at < ?1 AND NOT EXISTS (SELECT 1 FROM reservations WHERE reservations.ref = old.ref)
    ORDER BY old.created_at LIMIT ?2)`;

/**
 * Remove old offers after a new offer is stored. A failure here must not fail the new offer.
 */
async function removeOldOffers(env, now) {
  try {
    const before = new Date(now.getTime() - OFFER_KEEP_DAYS * DAY_MS).toISOString();
    await env.DB.prepare(REMOVE_OLD_OFFERS).bind(before, REMOVE_OLD_LIMIT).run();
  } catch (failure) {
    console.error(`Old offers not removed: ${failure?.message ?? "unknown"}`);
  }
}

/**
 * POST /api/offers { item_id, city }
 *
 * Sign an offer for the live stock and store it. Return 201 { ref, kind }.
 * The request changes no stock. A bad request returns 400 and stores nothing. A visitor over a
 * limit gets 429 { error: "too_many_requests" } with Retry-After, and the shop signs nothing.
 */
export async function handleCreateOffer(request, env, now = new Date()) {
  const offerRequest = await readOfferRequest(request, env, now);
  if (offerRequest.refusal) return offerRequest.refusal;
  const { row } = offerRequest;
  const refusal = await overWriteLimit(request, env, "offers", now);
  if (refusal) return refusal;

  const jwk = readPrivateJwk(env);
  for (let attempt = 0; attempt < REF_ATTEMPTS; attempt += 1) {
    const ref = newRef();
    const statement = await buildStatement(env, row, offerRequest.city, ref, now);
    const envelope = await signStatement(statement, jwk, KEY_ID);
    // A ref that another offer already has gives no change. Then try a new ref.
    const result = await env.DB.prepare("INSERT OR IGNORE INTO offers (ref, envelope, created_at) VALUES (?, ?, ?)")
      .bind(ref, JSON.stringify(envelope), statement.issued_at)
      .run();
    if (result.meta.changes === 1) {
      await removeOldOffers(env, now);
      return json({ ref, kind: statement.kind }, 201);
    }
  }
  throw new Error(`No free offer ref after ${REF_ATTEMPTS} attempts.`);
}

/**
 * Check the delivery options rule of the shop. Express must be faster and more expensive
 * than standard. Economy must be slower and cheaper. A bad rule is a setup fault.
 */
function checkOptionsRule(rule) {
  const whole = (value) => Number.isSafeInteger(value);
  const express = rule?.express;
  const economy = rule?.economy;
  const valid =
    whole(express?.daysDelta) && express.daysDelta < 0 && whole(express.priceDeltaMinor) && express.priceDeltaMinor > 0 &&
    whole(economy?.daysDelta) && economy.daysDelta > 0 && whole(economy.priceDeltaMinor) && economy.priceDeltaMinor < 0;
  if (!valid) throw new SetupError("The delivery options rule is missing or is not valid.");
  return rule;
}

/**
 * Return a number of distinct new refs.
 */
function distinctRefs(count) {
  const refs = new Set();
  while (refs.size < count) refs.add(newRef());
  return [...refs];
}

/**
 * Make the options of a set from the standard offer. The standard offer has its own ref
 * as the set. Express is signed only when it is faster than standard. Economy is signed
 * only when its price stays above 0.
 */
function optionStatements(standard, row, refs, rule) {
  const days = JSON.parse(row.delivery_days)[standard.city];
  const issued = new Date(standard.issued_at);
  const amount = standard.price.amount_minor;
  const option = (ref, terms, optionDays, optionAmount) => ({
    ...standard,
    ref,
    price: { ...standard.price, amount_minor: optionAmount },
    delivery_date: deliveryDate(issued, optionDays),
    set: standard.ref,
    terms,
  });
  const options = [];
  const expressDays = Math.max(1, days + rule.express.daysDelta);
  if (expressDays < days) options.push(option(refs[1], "express", expressDays, amount + rule.express.priceDeltaMinor));
  options.push(option(standard.ref, "standard", days, amount));
  const economyAmount = amount + rule.economy.priceDeltaMinor;
  if (economyAmount > 0) options.push(option(refs[2], "economy", days + rule.economy.daysDelta, economyAmount));
  return options;
}

/**
 * POST /api/offer-options { item_id, city }
 *
 * Sign a set of delivery options for the live stock and store them. Return
 * 201 { ref, kind, count }: ref is the standard option, which is also the set id, and
 * count is the number of signed options. It is 2 or 3 with the catalogs of the demo shops. It is 1 when
 * express is not faster and the economy price is not above 0. An item with no available stock gives
 * one out_of_stock statement without a set, and count 0. The request changes no stock.
 * A bad request returns 400 and stores nothing. A visitor over a limit gets 429, as in
 * handleCreateOffer.
 */
export async function handleCreateOptions(request, env, now, rule) {
  checkOptionsRule(rule);
  const offerRequest = await readOfferRequest(request, env, now);
  if (offerRequest.refusal) return offerRequest.refusal;
  const { row, city } = offerRequest;
  const refusal = await overWriteLimit(request, env, "offer-options", now);
  if (refusal) return refusal;

  const jwk = readPrivateJwk(env);
  for (let attempt = 0; attempt < REF_ATTEMPTS; attempt += 1) {
    const refs = distinctRefs(3);
    const standard = await buildStatement(env, row, city, refs[0], now);
    const statements = standard.kind === "offer" ? optionStatements(standard, row, refs, rule) : [standard];
    const envelopes = await Promise.all(statements.map((statement) => signStatement(statement, jwk, KEY_ID)));
    const insert = env.DB.prepare("INSERT INTO offers (ref, envelope, created_at) VALUES (?, ?, ?)");
    try {
      // One batch is one transaction. If a ref is taken, no option of the set is stored.
      await env.DB.batch(
        envelopes.map((envelope) => insert.bind(envelope.statement.ref, JSON.stringify(envelope), standard.issued_at)),
      );
    } catch (failure) {
      if (/UNIQUE constraint failed/.test(String(failure?.message))) continue;
      throw failure;
    }
    await removeOldOffers(env, now);
    const count = standard.kind === "offer" ? statements.length : 0;
    return json({ ref: standard.ref, kind: standard.kind, count }, 201);
  }
  throw new Error(`No free offer refs after ${REF_ATTEMPTS} attempts.`);
}

/**
 * GET /api/offers/:ref/options
 *
 * Return 200 { offers: [envelope, ...] } with the options of the set in the order
 * express, standard, economy. Return 404 { found: false } when no set has this ref.
 */
export async function handleGetOptions(env, ref) {
  if (typeof ref !== "string" || !REF_PATTERN.test(ref)) return json({ found: false }, 404);
  const { results } = await env.DB.prepare("SELECT envelope FROM offers WHERE json_extract(envelope, '$.statement.set') = ?")
    .bind(ref)
    .all();
  if (results.length === 0) return json({ found: false }, 404);
  const offers = results.map((row) => JSON.parse(row.envelope));
  offers.sort((a, b) => OFFER_TERMS.indexOf(a.statement.terms) - OFFER_TERMS.indexOf(b.statement.terms));
  return json({ offers });
}

/**
 * GET /api/offers/:ref
 *
 * Return 200 with the stored envelope, or 404 { found: false }.
 */
export async function handleGetOffer(env, ref) {
  if (typeof ref !== "string" || !REF_PATTERN.test(ref)) return json({ found: false }, 404);
  const row = await env.DB.prepare("SELECT envelope FROM offers WHERE ref = ?").bind(ref).first();
  if (!row) return json({ found: false }, 404);
  return json(JSON.parse(row.envelope));
}

/**
 * POST /api/reservations { ref }
 *
 * Hold one unit of the offer's item for RESERVATION_HOLD_MINUTES. After that time the
 * unit is available again, if no stock change of a demo item came in between (handleDemoStock).
 * Return 201 { reservation_id }, or 409 { reason } with reason:
 * - "not_found": no offer has this ref.
 * - "out_of_stock": the offer is of kind out_of_stock, or no unit is available now.
 * - "expired": the offer is no longer valid.
 * - "duplicate": the offer has a reservation already. One offer gives one reservation.
 * The request asks for no personal data. A bad request returns 400 and holds nothing.
 * A visitor who holds RESERVATIONS_PER_VISITOR units gets 429 { error: "too_many_reservations" }.
 * This answer has no signature: the unit can be available, so it does not break the promise.
 *
 * Each 201 and 409 answer also has "answer": the shop's signed answer (signAnswer in
 * shared/offer.js) with the ref, the reservation id or the reason, and the request time.
 * The promise ledger sets the stock outcome of a recorded promise from this answer.
 */
export async function handleReserve(request, env, now = new Date()) {
  const body = await readJsonBody(request, ["ref"]);
  if (body.refusal) return body.refusal;
  if (!REF_PATTERN.test(body.ref)) return error(400, "bad_request");
  const ref = body.ref;
  const jwk = readPrivateJwk(env);
  const shop = shopOrigin(env);
  const answeredAt = now.toISOString();
  const refusal = async (reason) => {
    const answer = await signAnswer({ v: 1, kind: "reservation_refused", ref, shop, reason, answered_at: answeredAt }, jwk, KEY_ID);
    return json({ reason, answer }, 409);
  };

  const offer = await env.DB.prepare("SELECT envelope FROM offers WHERE ref = ?").bind(ref).first();
  if (!offer) return refusal("not_found");
  const { statement } = JSON.parse(offer.envelope);
  if (statement.kind !== "offer") return refusal("out_of_stock");
  if (Date.parse(statement.expires_at) <= now.getTime()) return refusal("expired");
  const reserved = () => env.DB.prepare("SELECT 1 FROM reservations WHERE ref = ?").bind(ref).first();
  if (await reserved()) return refusal("duplicate");

  // One statement checks the available stock and adds the reservation, so two requests
  // at the same time cannot both take the last unit. The UNIQUE ref stops a second
  // reservation for the same offer.
  const reservationId = `RSV-${newRef()}`;
  // The same statement checks the limit of the visitor. One batch is one transaction, so each
  // reservation has its visitor.
  const visitor = await visitorOfDay(request, now);
  const windowStart = holdStart(env, now);
  const [result] = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO reservations (id, ref, created_at)
       SELECT ?3, ?4, ?5 WHERE (SELECT ${AVAILABLE_STOCK} FROM items WHERE id = ?6) > 0 AND ${VISITOR_HOLDS} < ?7`,
    ).bind(windowStart, visitor, reservationId, ref, now.toISOString(), statement.item.id, reservationsPerVisitor(env)),
    env.DB.prepare(
      `INSERT INTO reservation_visitors (reservation_id, visitor)
       SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM reservations WHERE id = ?1)`,
    ).bind(reservationId, visitor),
  ]);
  if (result.meta.changes === 1) {
    const answer = await signAnswer(
      { v: 1, kind: "reservation", ref, shop, reservation_id: reservationId, answered_at: answeredAt },
      jwk,
      KEY_ID,
    );
    return json({ reservation_id: reservationId, answer }, 201);
  }
  if (await reserved()) return refusal("duplicate");
  const { holds } = await env.DB.prepare(`SELECT ${VISITOR_HOLDS} AS holds`).bind(windowStart, visitor).first();
  if (holds >= reservationsPerVisitor(env)) {
    return json({ error: "too_many_reservations" }, 429, { "retry-after": String(holdMinutes(env) * 60) });
  }
  return refusal("out_of_stock");
}

/**
 * Send a signed statement to a write route of the public ledger, such as "stock-changes". The server sends it, not the page, and
 * waitUntil keeps the call alive when the visitor closes the connection. So a visitor cannot
 * leave it out. Return { recorded: true, seq } or { recorded: false, error }.
 * A ledger that does not answer does not stop the demo: the shop's own table has the change.
 */
async function recordInLedger(env, route, body) {
  const failed = (code) => ({ recorded: false, error: code });
  if (!env.LEDGER) return failed("ledger_unavailable");
  try {
    // The service binding goes to the ledger Worker. The Worker reads only the path.
    const response = await env.LEDGER.fetch(`https://firm-offer.pages.dev/ledger/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS),
    });
    const answer = await response.json();
    return response.ok ? { recorded: true, seq: answer.seq } : failed(String(answer.error ?? "ledger_unavailable"));
  } catch (failure) {
    console.error(`Not in the ledger (${route}): ${failure?.message ?? "unknown"}`);
    return failed("ledger_unavailable");
  }
}

/**
 * POST /api/demo/stock { item_id, stock }: "Shop owner (demo)" on the shop's page.
 *
 * Any visitor can set the stock of a demo item to 0, 1 or 5. stock is the number of units that
 * a buyer can reserve now. The units of earlier reservations are apart from it: those buyers
 * keep them, and they do not come back into the stock when the holds end.
 * The shop signs the change and sends it to the public ledger with the source "demo-owner".
 * Return 200 { item_id, stock, source, change, ledger }, 403 for another item, 400 for another
 * number, or 429 with Retry-After over DEMO_LIMITS. A refused change changes nothing.
 */
export async function handleDemoStock(request, env, demoItemIds, waitUntil, now = new Date()) {
  const body = await readJsonBody(request, ["item_id", "stock"], { stock: "number" });
  if (body.refusal) return body.refusal;
  const { item_id: itemId, stock } = body;
  if (!DEMO_STOCK_LEVELS.includes(stock)) return error(400, "bad_request");
  if (!demoItemIds.includes(itemId)) return error(403, "not_a_demo_item");

  const changedAt = now.toISOString();
  const change = await signStockChange(
    { v: 1, kind: "demo_stock_change", shop: shopOrigin(env), item_id: itemId, stock, source: DEMO_OWNER, changed_at: changedAt },
    readPrivateJwk(env),
    KEY_ID,
  );
  const id = crypto.randomUUID();
  const visitor = await visitorOfDay(request, now);
  const minuteAgo = new Date(now.getTime() - MINUTE_MS).toISOString();
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const count = (time, who) => `(SELECT COUNT(*) FROM demo_stock_changes WHERE changed_at > ${time}${who})`;
  const changed = (parameter) => `EXISTS (SELECT 1 FROM demo_stock_changes WHERE demo_stock_changes.id = ${parameter})`;
  // One batch is one transaction: the limits, the record of the change, the end of the holds
  // and the new stock. A hold that ended later would add a unit to the number of the visitor.
  // So each hold of this item ends now: its start moves back by the hold time.
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO demo_stock_changes (id, item_id, stock, source, visitor, changed_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE ${count("?7", " AND visitor = ?5")} < ?9 AND ${count("?8", " AND visitor = ?5")} < ?10
         AND ${count("?7", "")} < ?11 AND ${count("?8", "")} < ?12`,
    ).bind(
      id, itemId, stock, DEMO_OWNER, visitor, changedAt, minuteAgo, dayAgo,
      DEMO_LIMITS.visitorMinute, DEMO_LIMITS.visitorDay, DEMO_LIMITS.allMinute, DEMO_LIMITS.allDay,
    ),
    env.DB.prepare(
      `UPDATE reservations SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, ?2)
       WHERE created_at > ?1 AND ${changed("?4")}
         AND ref IN (SELECT ref FROM offers WHERE json_extract(envelope, '$.statement.item.id') = ?3)`,
    ).bind(holdStart(env, now), `-${holdMinutes(env)} minutes`, itemId, id),
    env.DB.prepare(`UPDATE items SET stock = ?1 WHERE id = ?2 AND ${changed("?3")}`).bind(stock, itemId, id),
  ]);
  if (inserted.meta.changes !== 1) {
    const day = await env.DB.prepare(`SELECT ${count("?1", " AND visitor = ?2")} AS mine, ${count("?1", "")} AS everyone`)
      .bind(dayAgo, visitor)
      .first();
    const dayIsOver = day.mine >= DEMO_LIMITS.visitorDay || day.everyone >= DEMO_LIMITS.allDay;
    return json({ error: "too_many_changes" }, 429, { "retry-after": dayIsOver ? "86400" : "60" });
  }
  const recorded = recordInLedger(env, "stock-changes", { change });
  waitUntil?.(recorded);
  return json({ item_id: itemId, stock, source: DEMO_OWNER, change, ledger: await recorded });
}

/**
 * POST /api/demo/delivery { ref, days_late }: "Report a delivery (demo)" on the shop's page.
 *
 * Nobody delivers a demo item, so the visitor chooses the day: the promised day (0) or 2 days
 * later (2). This day can be in the future. The offer must be for a demo item and must have a
 * reservation. The shop signs the report with the source "demo-owner" and sends it to the ledger.
 * The first report of an offer is final. A repeated request gets the same signed report and
 * sends it to the ledger again, because the buyer can record the promise after the report.
 *
 * Return 200 { report, promised_date, result, repeated, ledger }, 404 { error: "offer_not_found" },
 * 403 { error: "not_a_demo_item" }, 409 { error: "not_reserved" }, 400 for another request, or
 * 429 with Retry-After over DEMO_LIMITS (counted apart from the stock changes).
 */
export async function handleDemoDelivery(request, env, demoItemIds, waitUntil, now = new Date()) {
  const body = await readJsonBody(request, ["ref", "days_late"], { days_late: "number" });
  if (body.refusal) return body.refusal;
  const { ref, days_late: daysLate } = body;
  if (!REF_PATTERN.test(ref) || !DEMO_DAYS_LATE.includes(daysLate)) return error(400, "bad_request");
  const offer = await env.DB.prepare(
    "SELECT envelope, EXISTS (SELECT 1 FROM reservations WHERE reservations.ref = offers.ref) AS reserved FROM offers WHERE ref = ?",
  )
    .bind(ref)
    .first();
  if (!offer) return error(404, "offer_not_found");
  const { statement } = JSON.parse(offer.envelope);
  if (!demoItemIds.includes(statement.item.id)) return error(403, "not_a_demo_item");
  if (!offer.reserved) return error(409, "not_reserved");

  const stored = () => env.DB.prepare("SELECT envelope FROM delivery_reports WHERE ref = ?").bind(ref).first();
  let row = await stored();
  let repeated = row !== null;
  if (!row) {
    const reportedAt = now.toISOString();
    const deliveredOn = deliveryDate(new Date(`${statement.delivery_date}T00:00:00.000Z`), daysLate);
    const report = await signDelivery(
      { v: 1, kind: "delivery_report", ref, shop: shopOrigin(env), delivered_on: deliveredOn, source: DEMO_OWNER, reported_at: reportedAt },
      readPrivateJwk(env),
      KEY_ID,
    );
    const count = (time, who) => `(SELECT COUNT(*) FROM delivery_reports WHERE reported_at > ${time}${who})`;
    // One statement checks the limits and stores the report. When two requests come at the same
    // time, the first one wins and both get its report.
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO delivery_reports (ref, envelope, visitor, reported_at)
       SELECT ?1, ?2, ?3, ?4
       WHERE ${count("?5", " AND visitor = ?3")} < ?7 AND ${count("?6", " AND visitor = ?3")} < ?8
         AND ${count("?5", "")} < ?9 AND ${count("?6", "")} < ?10`,
    )
      .bind(
        ref, JSON.stringify(report), await visitorOfDay(request, now), reportedAt,
        new Date(now.getTime() - MINUTE_MS).toISOString(), new Date(now.getTime() - DAY_MS).toISOString(),
        DEMO_LIMITS.visitorMinute, DEMO_LIMITS.visitorDay, DEMO_LIMITS.allMinute, DEMO_LIMITS.allDay,
      )
      .run();
    row = await stored();
    if (!row) return json({ error: "too_many_reports" }, 429, { "retry-after": "60" });
    repeated = inserted.meta.changes !== 1;
  }

  const report = JSON.parse(row.envelope);
  const recorded = recordInLedger(env, "deliveries", { report });
  waitUntil?.(recorded);
  return json({
    report,
    promised_date: statement.delivery_date,
    result: deliveryResult(statement.delivery_date, report.statement.delivered_on),
    repeated,
    ledger: await recorded,
  });
}

/**
 * GET /.well-known/firm-offer-key.json
 *
 * Return the public key as a JWK Set, with "Access-Control-Allow-Origin: *".
 */
export function handleKey(env) {
  let jwk;
  try {
    jwk = readPrivateJwk(env);
  } catch (failure) {
    return serverError(failure);
  }
  const { kty, crv, x } = jwk;
  return json({ keys: [{ kid: KEY_ID, kty, crv, x }] }, 200, {
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=300",
  });
}

/**
 * Log a failure without request data or secret values, and return 500.
 */
function serverError(failure) {
  // Messages of setup faults and of runtime errors (such as D1) contain no secret values.
  // Request bodies are never logged.
  console.error(`Shop server error: ${failure?.name ?? "Error"}: ${failure?.message ?? "unknown"}`);
  return error(500, "server_error");
}

/**
 * Route a request under /api/ to its handler. An unexpected failure gives 500 JSON.
 *
 * deliveryOptions is the shop's rule for a set of delivery options:
 * { express: { daysDelta, priceDeltaMinor }, economy: { daysDelta, priceDeltaMinor } }.
 * demoItems: the ids of the items whose stock and delivery a visitor can set (handleDemoStock,
 * handleDemoDelivery). A shop without demo items has no such routes. waitUntil: the function of the Pages context.
 */
export async function routeApi(request, env, { deliveryOptions, demoItems = [], waitUntil } = {}) {
  try {
    return await dispatchApi(request, env, { deliveryOptions, demoItems, waitUntil });
  } catch (failure) {
    return serverError(failure);
  }
}

/**
 * Decode the ref in a path. Return null for bad percent-encoding.
 */
function decodeRef(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

async function dispatchApi(request, env, { deliveryOptions, demoItems, waitUntil }) {
  const { pathname } = new URL(request.url);
  const now = requestTime(request, env);
  if (pathname === "/api/items") {
    return request.method === "GET" ? handleItems(request, env, now) : error(405, "method_not_allowed");
  }
  if (pathname === "/api/offers") {
    return request.method === "POST" ? handleCreateOffer(request, env, now) : error(405, "method_not_allowed");
  }
  if (pathname === "/api/offer-options") {
    return request.method === "POST" ? handleCreateOptions(request, env, now, deliveryOptions) : error(405, "method_not_allowed");
  }
  if (pathname === "/api/reservations") {
    return request.method === "POST" ? handleReserve(request, env, now) : error(405, "method_not_allowed");
  }
  if (pathname === "/api/demo/stock" && demoItems.length > 0) {
    return request.method === "POST" ? handleDemoStock(request, env, demoItems, waitUntil, now) : error(405, "method_not_allowed");
  }
  if (pathname === "/api/demo/delivery" && demoItems.length > 0) {
    return request.method === "POST" ? handleDemoDelivery(request, env, demoItems, waitUntil, now) : error(405, "method_not_allowed");
  }
  const match = pathname.match(/^\/api\/offers\/([^/]+)$/);
  if (match) {
    if (request.method !== "GET") return error(405, "method_not_allowed");
    const ref = decodeRef(match[1]);
    return ref === null ? json({ found: false }, 404) : handleGetOffer(env, ref);
  }
  const optionsMatch = pathname.match(/^\/api\/offers\/([^/]+)\/options$/);
  if (optionsMatch) {
    if (request.method !== "GET") return error(405, "method_not_allowed");
    const ref = decodeRef(optionsMatch[1]);
    return ref === null ? json({ found: false }, 404) : handleGetOptions(env, ref);
  }
  return error(404, "not_found");
}
