#!/usr/bin/env node
// Check the signature of the published A2A Agent Card of Firm Offer.
//
// Usage: node scripts/verify-agent-card.mjs [card URL]
// The default URL is https://firm-offer.pages.dev/.well-known/agent-card.json.
//
// The script gets the card, reads the address of the public key (jku) from the protected
// header of its signature, gets that JWK Set and checks the signature (A2A 1.0.1, section 8.4:
// JWS over the RFC 8785 form of the card without "signatures"). The key must come from the
// origin of the card: a key from another origin proves nothing about this site.
//
// The last line of the output is "OK kid=<kid> jku=<url>" (exit code 0) or "FAIL <reason>"
// (exit code 1). Reasons: insecure_url, card_unavailable, no_signature, bad_header, foreign_jku,
// key_unavailable, unknown_kid, bad_signature.
//
// The card URL must be https. Plain http is allowed only on this computer (localhost,
// 127.0.0.1, ::1), for "npm run dev". The key fetch follows no redirect: a key from a redirect
// could come from another origin.

import { fileURLToPath } from "node:url";
import { verifyAgentCard } from "../shared/agent-card-signature.js";
import { isLocalHost } from "../shared/offer-verify.js";

export const DEFAULT_CARD_URL = "https://firm-offer.pages.dev/.well-known/agent-card.json";
const TIMEOUT_MS = 15_000;

/** Get JSON. Return { json, url } with the final URL after redirects, or null. */
async function getJson(url, { redirect = "follow" } = {}) {
  try {
    const response = await fetch(url, {
      redirect,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    return { json: await response.json(), url: response.url || url };
  } catch {
    return null;
  }
}

function secureUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || (url.protocol === "http:" && isLocalHost(url.hostname));
  } catch {
    return false;
  }
}

function readJku(card) {
  const [first] = Array.isArray(card?.signatures) ? card.signatures : [];
  if (typeof first?.protected !== "string") return { reason: "no_signature" };
  try {
    const header = JSON.parse(Buffer.from(first.protected, "base64url").toString("utf8"));
    return typeof header.jku === "string" ? { jku: header.jku } : { reason: "bad_header" };
  } catch {
    return { reason: "bad_header" };
  }
}

/**
 * Check the card at the URL. Return { ok: true, kid, jku } or { ok: false, reason }.
 */
export async function checkAgentCard(cardUrl) {
  if (!secureUrl(cardUrl)) return { ok: false, reason: "insecure_url" };
  const reply = await getJson(cardUrl);
  if (reply === null || reply.json === null || typeof reply.json !== "object") return { ok: false, reason: "card_unavailable" };
  // A redirect from http to https, or to another path, is fine: the key must come from the
  // origin that served the card.
  if (!secureUrl(reply.url)) return { ok: false, reason: "insecure_url" };
  const card = reply.json;
  const { jku, reason } = readJku(card);
  if (!jku) return { ok: false, reason };
  let keyUrl;
  try {
    keyUrl = new URL(jku);
  } catch {
    return { ok: false, reason: "bad_header" };
  }
  if (keyUrl.origin !== new URL(reply.url).origin) return { ok: false, reason: "foreign_jku" };
  const keyReply = await getJson(keyUrl.href, { redirect: "error" });
  if (keyReply === null) return { ok: false, reason: "key_unavailable" };
  const jwks = keyReply.json;
  const result = await verifyAgentCard(card, jwks);
  return result.ok ? { ok: true, kid: result.kid, jku } : result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.argv[2] ?? DEFAULT_CARD_URL;
  console.log(`Card: ${url}`);
  const result = await checkAgentCard(url);
  console.log(result.ok ? `OK kid=${result.kid} jku=${result.jku}` : `FAIL ${result.reason}`);
  process.exit(result.ok ? 0 : 1);
}
