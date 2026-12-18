// Unit tests for countText (sites/compare/src/count-text.js): a count with the correct
// word form, such as "1 shop" and "3 shops".

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { countText } from "../../sites/compare/src/count-text.js";

test("one takes the singular form", () => {
  assert.equal(countText(1, "shop"), "1 shop");
  assert.equal(countText(1, "promise"), "1 promise");
});

test("zero and more than one take the plural form", () => {
  assert.equal(countText(0, "shop"), "0 shops");
  assert.equal(countText(3, "shop"), "3 shops");
  assert.equal(countText(12, "promise"), "12 promises");
});

test("a word with an irregular plural takes the plural that the caller gives", () => {
  assert.equal(countText(2, "entry", "entries"), "2 entries");
  assert.equal(countText(1, "entry", "entries"), "1 entry");
});

test("each count other than 1 gives the plural, and no text has (s)", () => {
  fc.assert(fc.property(fc.nat(100_000), (n) => {
    const text = countText(n, "shop");
    assert.equal(text, n === 1 ? "1 shop" : `${n} shops`);
    assert.equal(text.includes("(s)"), false);
  }));
});
