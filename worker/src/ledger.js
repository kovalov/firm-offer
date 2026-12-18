// The promise ledger: /ledger/promises (Task 14).
//
// POST records a signed offer of a shop. The Worker does not trust the browser: it gets
// the shop's public key from the shop's own origin and checks the signature itself
// (verifyEnvelope from shared/offer.js). Only a valid, unexpired offer with kind "offer"
// goes into the ledger. The record has no buyer data: the Worker removes the field city.
// The same shop and ref again gives the first record's id and duplicate: true.
// Only the comparison site gets CORS for POST (COMPARE_ORIGINS).
//
// GET ?shop=<origin> returns the shop's counts and its latest promises. Any site can read
// the ledger, so GET has CORS *. The answer has demo: true, because in the contest the
// outcomes "kept" and "broken" are demo data. GET does not show the ref or the signature:
// with the ref, anyone can get the full envelope, city included, from the shop. With the
// signature and the five delivery cities, anyone can find the city by trial verification.
//
// The key request goes to an address that the caller chooses, so the Worker limits it:
// the shop must be a bare origin on https. A shop on http://127.0.0.1 is allowed only when
// ALLOW_LOCAL_HTTP_SHOPS is "true" (local tests and development). The request follows no
// redirect, stops after KEY_TIMEOUT_MS and reads at most MAX_KEY_BYTES.

import { verifyEnvelope } from "../../shared/offer.js";

export const LEDGER_PATH = "/ledger/promises";

const KEY_PATH = "/.well-known/firm-offer-key.json";
const KEY_TIMEOUT_MS = 5_000;
const MAX_KEY_BYTES = 16 * 1024;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_PROMISES = 50;
// An Ed25519 signature has 64 bytes: 86 characters of base64url without padding.
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{86}$/;
// The statement fields of the offer contract that the ledger keeps. It does not keep city
// and any other field that a shop adds.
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

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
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
 * Read a body as text. Return null when it has more than maxBytes bytes.
 */
async function readLimited(body, maxBytes) {
  if (!body) return "";
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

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

async function recordPromise(request, env) {
  const cors = writeCors(request, env);
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) return json(415, { error: "unsupported_media_type" }, cors);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) {
    return json(413, { error: "payload_too_large" }, cors);
  }
  const text = await readLimited(request.body, MAX_BODY_BYTES);
  if (text === null) return json(413, { error: "payload_too_large" }, cors);

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "bad_request" }, cors);
  }
  if (!isPlainObject(body) || !isPlainObject(body.envelope)) return json(400, { error: "bad_request" }, cors);
  const { envelope } = body;

  // The key comes from the shop that the statement names. The signature check below
  // proves that this shop signed the statement. Before the key request, the Worker does the
  // checks that need no key, so that an envelope without a signature sends no request.
  const shop = isPlainObject(envelope.statement) ? envelope.statement.shop : undefined;
  if (typeof shop !== "string" || typeof envelope.kid !== "string" || !SIGNATURE_TEXT.test(envelope.signature ?? "")) {
    return json(422, { error: "bad_signature" }, cors);
  }
  const url = keyUrl(shop, env);
  const keys = url ? await fetchKeys(url) : null;
  if (!keys) return json(422, { error: "key_unavailable" }, cors);

  const result = await verifyEnvelope(envelope, { keys, expectedShop: shop, now: new Date() });
  if (result.state === "unconfirmed") return json(422, { error: result.reason }, cors);
  if (result.state !== "confirmed") return json(422, { error: "out_of_stock" }, cors);

  const statement = Object.fromEntries(STORED_FIELDS.map((field) => [field, result.statement[field]]));
  const inserted = await env.DB.prepare(
    `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (shop, ref) DO NOTHING RETURNING id`,
  )
    .bind(statement.shop, statement.ref, JSON.stringify(statement), envelope.signature, new Date().toISOString())
    .first();
  if (inserted) {
    log("ledger_promise_recorded", { shop: statement.shop, id: inserted.id });
    return json(201, { id: inserted.id }, cors);
  }
  const existing = await env.DB.prepare("SELECT id FROM promises WHERE shop = ?1 AND ref = ?2")
    .bind(statement.shop, statement.ref)
    .first();
  return json(200, { id: existing.id, duplicate: true }, cors);
}

/**
 * Read the counts and the latest promises of one shop. The GET route and the MCP tool
 * get_shop_promises (mcp.js) give the same answer.
 *
 * :param env: The Worker environment with DB.
 * :param shop: The shop origin, such as https://voltaudio-shop.pages.dev.
 * :returns: { shop, count, kept, broken, demo: true, promises }, or null when shop is not a bare origin.
 */
export async function shopPromises(env, shop) {
  if (!bareOrigin(shop)) return null;
  const [counts, latest] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(outcome = 'kept'), 0) AS kept,
              COALESCE(SUM(outcome = 'broken'), 0) AS broken
       FROM promises WHERE shop = ?1`,
    ).bind(shop),
    env.DB.prepare(
      `SELECT id, statement, recorded_at, outcome FROM promises WHERE shop = ?1 ORDER BY id DESC LIMIT ${MAX_PROMISES}`,
    ).bind(shop),
  ]);
  const { count, kept, broken } = counts.results[0];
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
      outcome: row.outcome,
    };
  });
  return { shop, count, kept, broken, demo: true, promises };
}

async function readPromises(request, env) {
  const answer = await shopPromises(env, new URL(request.url).searchParams.get("shop"));
  if (!answer) return json(400, { error: "bad_request" }, READ_CORS);
  return json(200, answer, READ_CORS);
}

/**
 * Handle OPTIONS, GET and POST on LEDGER_PATH.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment: DB, COMPARE_ORIGINS and ALLOW_LOCAL_HTTP_SHOPS.
 * :returns: The JSON reply.
 */
export async function handleLedger(request, env) {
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
    if (isRead) return await readPromises(request, env);
    if (request.method === "POST") return await recordPromise(request, env);
    return json(405, { error: "method_not_allowed" }, { ...cors, Allow: "GET, POST, OPTIONS" });
  } catch (error) {
    log("ledger_error", { method: request.method, message: String(error?.message ?? error) });
    return json(503, { error: "ledger_unavailable" }, cors);
  }
}
