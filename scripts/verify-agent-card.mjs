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
// (exit code 1). Reasons: card_unavailable, no_signature, bad_header, foreign_jku,
// key_unavailable, unknown_kid, bad_signature.

import { fileURLToPath } from "node:url";
import { verifyAgentCard } from "../shared/agent-card-signature.js";

export const DEFAULT_CARD_URL = "https://firm-offer.pages.dev/.well-known/agent-card.json";
const TIMEOUT_MS = 15_000;

async function getJson(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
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
  const card = await getJson(cardUrl);
  if (card === null || typeof card !== "object") return { ok: false, reason: "card_unavailable" };
  const { jku, reason } = readJku(card);
  if (!jku) return { ok: false, reason };
  let keyUrl;
  try {
    keyUrl = new URL(jku);
  } catch {
    return { ok: false, reason: "bad_header" };
  }
  if (keyUrl.origin !== new URL(cardUrl).origin) return { ok: false, reason: "foreign_jku" };
  const jwks = await getJson(keyUrl.href);
  if (jwks === null) return { ok: false, reason: "key_unavailable" };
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
