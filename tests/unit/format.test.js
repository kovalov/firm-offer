// The price format of the pages.

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPrice } from "../../sites/compare/src/format.js";

test("a price in minor units uses the digits of its currency", () => {
  const digits = (price) => formatPrice(price).replace(/[^\d.,]/g, "");
  assert.equal(formatPrice({ amount_minor: 18900, currency: "EUR" }), "€189.00");
  assert.equal(digits({ amount_minor: 18900, currency: "JPY" }), "18,900");
  assert.equal(digits({ amount_minor: 18900, currency: "KWD" }), "18.900");
});
