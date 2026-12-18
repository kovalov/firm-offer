// The JWK thumbprint of a shop's Ed25519 public key (RFC 7638, with RFC 8037 for OKP keys).
//
// The thumbprint is the base64url SHA-256 of the canonical JSON of the required members
// crv, kty and x, in this order, without white space. It identifies the key and does not
// change when the key file adds members such as kid or use. The comparison page shows it
// next to an offer, so that a buyer can compare the key with the shop's key file.
//
// This module runs in the browser and in Node. It uses only Web APIs.

function encodeBase64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Return the RFC 7638 thumbprint of an Ed25519 public JWK as base64url text.
 * Throw a TypeError for a JWK that is not an Ed25519 OKP key with a text x.
 */
export async function jwkThumbprint(jwk) {
  if (jwk === null || typeof jwk !== "object" || jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw new TypeError("jwkThumbprint: the key is not an Ed25519 public JWK");
  }
  // JSON.stringify writes the members in this order and escapes the text as RFC 7638 needs.
  const text = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return encodeBase64url(new Uint8Array(digest));
}

/**
 * Return the JWK with this kid from a JWK Set, or null.
 */
export function keyForKid(keys, kid) {
  if (keys === null || typeof keys !== "object" || !Array.isArray(keys.keys)) return null;
  return keys.keys.find((entry) => entry !== null && typeof entry === "object" && entry.kid === kid) ?? null;
}
