import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { REF_PATTERN, newRef, normalizeRef } from "../../shared/ref.js";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const refArbitrary = fc
  .array(fc.constantFrom(...ALPHABET), { minLength: 8, maxLength: 8 })
  .map((chars) => chars.join(""));

test("REF_PATTERN accepts 8 characters of the alphabet only", () => {
  assert.equal(REF_PATTERN.test("7KQ2MXRA"), true);
  assert.equal(REF_PATTERN.test("7KQ2MXR"), false);
  assert.equal(REF_PATTERN.test("7KQ2MXRAB"), false);
  assert.equal(REF_PATTERN.test("7kq2mxra"), false);
  for (const banned of ["I", "L", "O", "0", "1"]) {
    assert.equal(REF_PATTERN.test(`7KQ2MXR${banned}`), false, banned);
  }
});

test("newRef matches REF_PATTERN for 10 000 calls", () => {
  for (let i = 0; i < 10_000; i += 1) {
    const ref = newRef();
    assert.match(ref, REF_PATTERN);
  }
});

test("newRef uses every character of the alphabet", () => {
  const seen = new Set();
  for (let i = 0; i < 2_000; i += 1) {
    for (const char of newRef()) seen.add(char);
  }
  assert.equal([...seen].sort().join(""), [...ALPHABET].sort().join(""));
});

test("normalizeRef accepts lower case with a hyphen", () => {
  assert.equal(normalizeRef("7kq2-mxra"), "7KQ2MXRA");
});

test("normalizeRef removes the OFFER label and spaces", () => {
  assert.equal(normalizeRef("OFFER: 7KQ2 MXRA"), "7KQ2MXRA");
});

test("normalizeRef removes another label before a colon", () => {
  assert.equal(normalizeRef("Offer code: 7kq2-mxra"), "7KQ2MXRA");
});

test("normalizeRef removes an OFFER label without a colon", () => {
  assert.equal(normalizeRef("OFFER 7KQ2MXRA"), "7KQ2MXRA");
});

test("normalizeRef removes quotes, back ticks and a final period", () => {
  assert.equal(normalizeRef("`7KQ2MXRA`."), "7KQ2MXRA");
  assert.equal(normalizeRef('"7KQ2MXRA"'), "7KQ2MXRA");
});

test("normalizeRef rejects a character outside the alphabet", () => {
  assert.equal(normalizeRef("7KQ2MXR0"), null);
});

test("normalizeRef rejects two references in one text", () => {
  assert.equal(normalizeRef("7KQ2MXRA 4F2TCAPN"), null);
});

test("normalizeRef rejects two references that each have a label", () => {
  assert.equal(normalizeRef("OFFER: 7KQ2MXRA, OFFER: 4F2TCAPN"), null);
  assert.equal(normalizeRef("Volta 7KQ2MXRA: 4F2TCAPN"), null);
});

test("normalizeRef accepts a label of words before the colon", () => {
  assert.equal(normalizeRef("Volta Audio offer: 7KQ2MXRA"), "7KQ2MXRA");
  assert.equal(normalizeRef("OFFER:7KQ2MXRA;"), "7KQ2MXRA");
});

test("normalizeRef accepts a label without a colon", () => {
  assert.equal(normalizeRef("Offer code 7kq2-mxra"), "7KQ2MXRA");
  assert.equal(normalizeRef("ref 7KQ2MXRA"), "7KQ2MXRA");
  assert.equal(normalizeRef("OFFER7KQ2MXRA"), "7KQ2MXRA");
});

test("normalizeRef keeps a bare reference that starts with REF", () => {
  assert.equal(normalizeRef("REF7KQ2M"), "REF7KQ2M");
});

test("normalizeRef keeps a reference that starts with REF after an OFFER label", () => {
  assert.equal(normalizeRef("OFFER REF7KQ2M"), "REF7KQ2M");
  assert.equal(normalizeRef("  OFFER REF7KQ2M  "), "REF7KQ2M");
  assert.equal(normalizeRef("OFFER: REF7KQ2M"), "REF7KQ2M");
  assert.equal(normalizeRef("OFFER REF REF7KQ2M"), "REF7KQ2M");
});

test("normalizeRef accepts a label with Markdown, an underscore, a hyphen or an apostrophe", () => {
  for (const text of ["**OFFER:** 7KQ2MXRA", "offer_ref: 7KQ2MXRA", "Offer-code: 7KQ2MXRA", "Volta Audio's offer: 7KQ2MXRA", "Ref. 7KQ2MXRA"]) {
    assert.equal(normalizeRef(text), "7KQ2MXRA", text);
  }
});

test("normalizeRef removes brackets, smart quotes, dashes and zero-width spaces", () => {
  for (const text of ["[7KQ2MXRA]", "(7KQ2MXRA)", "<7KQ2MXRA>", "#7KQ2MXRA", "\u201c7KQ2MXRA\u201d", "7KQ2\u2013MXRA", "7KQ2\u200bMXRA"]) {
    assert.equal(normalizeRef(text), "7KQ2MXRA", text);
  }
});

test("normalizeRef rejects empty text, other text and values that are not strings", () => {
  assert.equal(normalizeRef(""), null);
  assert.equal(normalizeRef("OFFER: none"), null);
  assert.equal(normalizeRef(null), null);
  assert.equal(normalizeRef(undefined), null);
  assert.equal(normalizeRef(12345678), null);
});

test("property: normalizeRef returns null or a string that matches REF_PATTERN", async () => {
  await fc.assert(
    fc.property(fc.string({ unit: "grapheme-ascii" }), (text) => {
      const ref = normalizeRef(text);
      return ref === null || REF_PATTERN.test(ref);
    }),
    { numRuns: 2_000 },
  );
  await fc.assert(
    fc.property(fc.string(), (text) => {
      const ref = normalizeRef(text);
      return ref === null || REF_PATTERN.test(ref);
    }),
    { numRuns: 2_000 },
  );
});

test("property: normalizeRef recovers a reference from common formats", async () => {
  await fc.assert(
    fc.property(
      refArbitrary,
      fc.constantFrom(
        (r) => r,
        (r) => r.toLowerCase(),
        (r) => `${r.slice(0, 4)}-${r.slice(4)}`,
        (r) => `${r.slice(0, 4)} ${r.slice(4)}`.toLowerCase(),
        (r) => `OFFER: ${r}`,
        (r) => `Offer code: ${r.toLowerCase()}`,
        (r) => `  OFFER ${r}  `,
      ),
      (ref, format) => normalizeRef(format(ref)) === ref,
    ),
    { numRuns: 2_000 },
  );
});
