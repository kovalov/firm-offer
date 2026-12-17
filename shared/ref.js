// The offer reference: a short code that the model carries from a shop to the comparison site.
// This module runs in the browser, in Pages Functions and in Node. It uses only Web APIs.

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const REF_LENGTH = 8;
// 248 = 31 * 8. A byte at or above this value would make some characters more frequent.
const BYTE_LIMIT = Math.floor(256 / ALPHABET.length) * ALPHABET.length;

export const REF_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

/**
 * Make a new random reference. Each character has the same probability.
 */
export function newRef() {
  let ref = "";
  const bytes = new Uint8Array(16);
  while (ref.length < REF_LENGTH) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < BYTE_LIMIT && ref.length < REF_LENGTH) {
        ref += ALPHABET[byte % ALPHABET.length];
      }
    }
  }
  return ref;
}

/**
 * Get a reference from the text that a model wrote, such as "OFFER: 7kq2-mxra".
 * Return null when the text does not hold exactly one valid reference.
 */
export function normalizeRef(text) {
  if (typeof text !== "string") return null;
  let value = text.toUpperCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
  // A label such as "OFFER:", "**Offer:**" or "offer_ref:" ends at the last colon. A label
  // has no digits and no commas, so most text with a second reference before the colon
  // fails. A second reference without digits is not detected.
  const colon = value.lastIndexOf(":");
  if (colon >= 0) {
    if (!/^[A-Z \u00A0*_\-'\u2019#().]*$/.test(value.slice(0, colon))) return null;
    value = value.slice(colon + 1);
  }
  // A label without a colon. A reference never contains "O", so it never starts with
  // "OFFER" or "CODE". "REF" is a label only when a space follows it, because a
  // reference can start with "REF".
  value = value.trim().replace(/^(?:OFFER(?:\s+(?:CODE|REF|REFERENCE)(?=\s))?\s*|CODE\s*|(?:REF|REFERENCE)\.?\s+)/, "");
  value = value.replace(/[\s\-\u2010-\u2015`'"\u2018\u2019\u201C\u201D*.,;#()[\]<>]/g, "");
  return REF_PATTERN.test(value) ? value : null;
}
