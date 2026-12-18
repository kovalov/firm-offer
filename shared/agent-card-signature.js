// Sign and verify an A2A Agent Card (A2A 1.0.1, section 8.4).
//
// The signed content is the card without its "signatures" field, as RFC 8785 canonical JSON.
// The JWS payload is not in the card: an AgentCardSignature has only "protected",
// "signature" and an optional "header". The signing input is
// BASE64URL(protected header) + "." + BASE64URL(canonical card).
//
// The key is Ed25519 and the JWS algorithm is EdDSA (RFC 8037). A2A 8.4.1 tells a verifier to
// remove fields with default values before it canonicalizes. The card of Firm Offer has no such
// fields (tests/unit/agent-card-signature.test.js checks this), so this module signs the card
// as it is.
//
// This module runs in Workers, in Pages Functions and in Node. It uses only Web APIs.

import { canonicalJson } from "./canonical-json.js";
import { decodeBase64url, encodeBase64url } from "./offer.js";

const ED25519 = { name: "Ed25519" };
const ALG = "EdDSA";
const SIGNATURE_BYTES = 64;
const PUBLIC_KEY_BYTES = 32;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withoutSignatures(card) {
  const { signatures, ...rest } = card;
  return rest;
}

/**
 * Return the bytes that the signature covers: the protected header as it is in the card, a
 * dot, and the base64url of the canonical card without "signatures".
 */
export function agentCardSigningInput(card, protectedB64) {
  const payload = encodeBase64url(new TextEncoder().encode(canonicalJson(withoutSignatures(card))));
  return new TextEncoder().encode(`${protectedB64}.${payload}`);
}

/**
 * Sign the card with an Ed25519 private JWK. Return a new card with one signature. The old
 * "signatures" field is replaced.
 */
export async function signAgentCard(card, privateJwk, { kid, jku }) {
  if (!isPlainObject(card)) throw new TypeError("signAgentCard: the card is not a JSON object");
  if (typeof kid !== "string" || kid === "") throw new TypeError("signAgentCard: the kid is empty");
  const header = { alg: ALG, typ: "JOSE", kid };
  if (jku !== undefined) header.jku = jku;
  const protectedB64 = encodeBase64url(new TextEncoder().encode(JSON.stringify(header)));
  // Import only the key fields. Some runtimes refuse other JWK fields, such as key_ops.
  const { kty, crv, x, d } = privateJwk;
  const key = await crypto.subtle.importKey("jwk", { kty, crv, x, d }, ED25519, false, ["sign"]);
  const unsigned = withoutSignatures(card);
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, key, agentCardSigningInput(unsigned, protectedB64)));
  return { ...unsigned, signatures: [{ protected: protectedB64, signature: encodeBase64url(signature) }] };
}

/** Read the protected header. Return null if it is not a JSON object with alg EdDSA and a kid. */
function readHeader(protectedB64) {
  const bytes = decodeBase64url(protectedB64);
  if (!bytes) return null;
  let header;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isPlainObject(header) || header.alg !== ALG || typeof header.kid !== "string" || header.kid === "") return null;
  // A2A 8.4 has no critical extensions for the card. A header that needs one is not ours.
  if (Object.hasOwn(header, "crit")) return null;
  return header;
}

async function importPublicKey(jwk) {
  if (!isPlainObject(jwk) || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return null;
  const x = decodeBase64url(jwk.x);
  if (!x || x.length !== PUBLIC_KEY_BYTES) return null;
  try {
    return await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, ED25519, false, ["verify"]);
  } catch {
    return null;
  }
}

/**
 * Verify the signatures of a card with a JWK Set. The card is good when one signature is good.
 * Return { ok: true, kid } or { ok: false, reason }. A card without signatures gives
 * no_signature. Otherwise the reason is the most useful one that a signature gave, in this
 * order: bad_signature, unknown_kid, bad_header.
 */
export async function verifyAgentCard(card, jwks) {
  const signatures = isPlainObject(card) && Array.isArray(card.signatures) ? card.signatures : [];
  if (signatures.length === 0) return { ok: false, reason: "no_signature" };
  const keys = isPlainObject(jwks) && Array.isArray(jwks.keys) ? jwks.keys : [];
  const reasons = new Set();
  for (const entry of signatures) {
    const header = isPlainObject(entry) && typeof entry.protected === "string" ? readHeader(entry.protected) : null;
    if (!header) {
      reasons.add("bad_header");
      continue;
    }
    const jwk = keys.find((candidate) => isPlainObject(candidate) && candidate.kid === header.kid);
    const key = jwk ? await importPublicKey(jwk) : null;
    if (!key) {
      reasons.add("unknown_kid");
      continue;
    }
    const signature = typeof entry.signature === "string" ? decodeBase64url(entry.signature) : null;
    const good =
      signature !== null &&
      signature.length === SIGNATURE_BYTES &&
      (await crypto.subtle.verify(ED25519, key, signature, agentCardSigningInput(card, entry.protected)));
    if (good) return { ok: true, kid: header.kid };
    reasons.add("bad_signature");
  }
  // The most useful reason for a person: a bad signature says more than a bad header.
  for (const reason of ["bad_signature", "unknown_kid", "bad_header"]) {
    if (reasons.has(reason)) return { ok: false, reason };
  }
  return { ok: false, reason: "bad_signature" };
}
