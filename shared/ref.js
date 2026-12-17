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
  let value = text.toUpperCase();
  // Remove a label such as "OFFER:" or "Offer code:". A label ends at the last colon.
  value = value.slice(value.lastIndexOf(":") + 1);
  value = value.replace(/[\s\-`'"*.,]/g, "");
  // Remove an "OFFER" label without a colon. A reference never starts with "O".
  value = value.replace(/^OFFER/, "");
  return REF_PATTERN.test(value) ? value : null;
}
