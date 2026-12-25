// Check one offer that a person pastes into the check page: a signed envelope or an offer link.
//
// The check uses verifyEnvelope from offer.js, the same function that the comparison site and
// the ledger use. This module does not read from the network itself. The caller gives
// readOffer(origin, ref) and readKeys(origin). On the check page they are the bridge read and
// the key read of the comparison site (offer-resolver.js).
//
// This module runs in the browser and in Node. It uses only Web APIs.

import { canonicalJson } from "./canonical-json.js";
import { deliveryBeforeOffer, verifyEnvelope } from "./offer.js";
import { REF_PATTERN } from "./ref.js";

export const KEY_PATH = "/.well-known/firm-offer-key.json";
const OFFER_PATH = /^\/api\/offers\/([A-Za-z0-9]{8})\/?$/;
const CHECK_PAGE_PATH = /\/verify(?:\.html)?$/;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// An Ed25519 signature has 64 bytes: 86 characters of base64url without padding.
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{86}$/;
// Characters that the URL parser removes or that hide part of a link in the text field.
const HIDDEN_CHARACTERS = /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200d\u2060\ufeff]/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * True when a page on this host may check shops on plain http on this computer.
 */
export function isLocalHost(hostname) {
  return LOCAL_HOSTS.has(hostname);
}

/**
 * A shop must be on https. Plain http is allowed only for a shop on this computer, and only
 * when the check page itself runs on this computer (allowLocalHttp).
 */
function allowedScheme(url, allowLocalHttp) {
  return url.protocol === "https:" || (allowLocalHttp && url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
}

/**
 * Return the value when it is a bare shop origin, such as "https://shop.example".
 * Otherwise return null.
 */
export function shopOrigin(value, { allowLocalHttp = false } = {}) {
  if (typeof value !== "string") return null;
  const url = parseUrl(value);
  if (!url || !allowedScheme(url, allowLocalHttp) || url.username || url.password) return null;
  return url.origin === value ? value : null;
}

/**
 * The link to one offer: GET on this address gives the signed envelope.
 */
export function offerLink(origin, ref) {
  return `${origin}/api/offers/${ref}`;
}

function parseOfferUrl(text, allowLocalHttp) {
  if (HIDDEN_CHARACTERS.test(text)) return null;
  const url = parseUrl(text);
  if (!url || !allowedScheme(url, allowLocalHttp) || url.username || url.password || url.search || url.hash) return null;
  if (text.includes("?") || text.includes("#")) return null;
  // The origin must be the text that the visitor sees. The URL parser changes some hosts:
  // it makes U+3002 a dot and writes other letters as punycode.
  if (!text.toLowerCase().startsWith(`${url.origin}/`)) return null;
  const match = url.pathname.match(OFFER_PATH);
  const ref = match?.[1].toUpperCase();
  if (!ref || !REF_PATTERN.test(ref)) return null;
  return { kind: "link", origin: url.origin, ref };
}

/**
 * Read what a person pasted: an envelope as JSON, an offer link, or a link to the check page
 * with ?offer=<offer link>. Return { kind: "envelope", envelope }, { kind: "link", origin, ref }
 * or { kind: "invalid", reason }. This function never throws.
 */
export function parseOfferInput(text, { allowLocalHttp = false } = {}) {
  const notLink = { kind: "invalid", reason: "not_an_offer_link" };
  if (typeof text !== "string") return notLink;
  const value = text.trim();
  if (value.startsWith("{") || value.startsWith("[")) {
    let envelope;
    try {
      envelope = JSON.parse(value);
    } catch {
      return { kind: "invalid", reason: "bad_json" };
    }
    if (!isPlainObject(envelope) || !isPlainObject(envelope.statement)) return { kind: "invalid", reason: "not_an_envelope" };
    return { kind: "envelope", envelope };
  }
  const direct = parseOfferUrl(value, allowLocalHttp);
  if (direct) return direct;
  // A link to the check page carries one offer link. It never carries another check page link.
  const page = parseUrl(value);
  if (page && CHECK_PAGE_PATH.test(page.pathname)) {
    const inner = page.searchParams.get("offer");
    const parsed = inner === null ? null : parseOfferUrl(inner.trim(), allowLocalHttp);
    if (parsed) return parsed;
  }
  return notLink;
}

function publicKey(keys, kid) {
  const jwk = Array.isArray(keys?.keys) ? keys.keys.find((entry) => isPlainObject(entry) && entry.kid === kid) : null;
  return jwk ? { kid: jwk.kid, x: jwk.x } : null;
}

/**
 * Check the offer from parseOfferInput.
 *
 * readOffer(origin, ref) returns the envelope or { found: false }, and throws when the shop
 * does not answer. readKeys(origin) returns the JWK Set of the shop or null.
 *
 * Return { state, reason?, signatureValid, shop?, ref?, keyUrl?, key?, statement?, envelope? }.
 * state is "confirmed", "out_of_stock", "unconfirmed" or "invalid" (the input is not an offer).
 * signatureValid is true when the shop's key signed this statement and the statement follows
 * the offer contract. That is also true for an offer that expired, did not start yet or promises
 * a delivery before the day of the offer. statement is given only
 * when signatureValid is true. This function never throws.
 */
export async function checkOffer(input, { readOffer, readKeys, now = new Date(), allowLocalHttp = false } = {}) {
  if (input?.kind !== "link" && input?.kind !== "envelope") {
    return { state: "invalid", reason: input?.reason ?? "not_an_offer_link", signatureValid: false };
  }
  let envelope;
  let shop;
  let ref;
  if (input.kind === "link") {
    ({ origin: shop, ref } = input);
    const unconfirmed = (reason) => ({ state: "unconfirmed", reason, signatureValid: false, shop, ref });
    try {
      envelope = await readOffer(shop, ref);
    } catch {
      return unconfirmed("shop_unreachable");
    }
    if (!isPlainObject(envelope) || envelope.found === false) return unconfirmed("offer_not_found");
  } else {
    envelope = input.envelope;
    shop = shopOrigin(envelope?.statement?.shop, { allowLocalHttp });
    ref = typeof envelope?.statement?.ref === "string" ? envelope.statement.ref : undefined;
    // Without a shop origin there is no address for the key. The check asks no site.
    if (!shop) return { state: "unconfirmed", reason: "wrong_shop", signatureValid: false, ref };
  }

  const base = { shop, ref, keyUrl: `${shop}${KEY_PATH}` };
  // Step 2 of OFFER.md comes before the key read: a malformed envelope needs no request.
  if (!isPlainObject(envelope.statement) || typeof envelope.kid !== "string" || !SIGNATURE_TEXT.test(envelope.signature ?? "")) {
    return { ...base, state: "unconfirmed", reason: "bad_signature", signatureValid: false };
  }
  let keys;
  try {
    keys = await readKeys(shop);
  } catch {
    keys = null;
  }
  if (!keys) return { ...base, state: "unconfirmed", reason: "key_unavailable", signatureValid: false };

  const result = await verifyEnvelope(envelope, { expectedShop: shop, keys, now });
  // verifyEnvelope checks the signature, then the contract, then the shop, then the times.
  // So "expired" and "not_yet_valid" mean that every other check passed.
  const signatureValid = result.state !== "unconfirmed" || result.reason === "expired" || result.reason === "not_yet_valid";
  if (!signatureValid) return { ...base, state: "unconfirmed", reason: result.reason, signatureValid };

  const statement = result.statement ?? JSON.parse(canonicalJson(envelope.statement));
  // A shop that answers a link with the offer of another reference does not give this offer.
  if (input.kind === "link" && statement.ref !== ref) {
    return { ...base, state: "unconfirmed", reason: "offer_not_found", signatureValid: false };
  }
  // The first check that fails gives the reason, and the times come first (OFFER.md, section 6).
  const impossible = !result.reason && deliveryBeforeOffer(statement);
  return {
    ...base,
    state: impossible ? "unconfirmed" : result.state,
    ...(impossible ? { reason: "delivery_before_offer" } : result.reason ? { reason: result.reason } : {}),
    signatureValid,
    key: publicKey(keys, envelope.kid),
    statement,
    envelope,
  };
}
