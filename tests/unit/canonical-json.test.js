import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import canonicalize from "canonicalize";
import { canonicalJson } from "../../shared/canonical-json.js";

/**
 * Make a deep copy with the keys of each object in reverse order.
 */
function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === "object") {
    const copy = {};
    for (const key of Object.keys(value).reverse()) {
      Object.defineProperty(copy, key, { value: reverseKeys(value[key]), enumerable: true, writable: true, configurable: true });
    }
    return copy;
  }
  return value;
}

test("canonicalJson sorts keys at each level and writes no spaces", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
});

test("canonicalJson keeps the order of array items", () => {
  assert.equal(canonicalJson([3, { b: 1, a: 2 }, "x"]), '[3,{"a":2,"b":1},"x"]');
});

test("canonicalJson writes primitive values as JSON", () => {
  assert.equal(canonicalJson(null), "null");
  assert.equal(canonicalJson(true), "true");
  assert.equal(canonicalJson(18900), "18900");
  assert.equal(canonicalJson("a\"b\n"), '"a\\"b\\n"');
});

test("canonicalJson sorts keys by UTF-16 code unit, not by locale", () => {
  assert.equal(canonicalJson({ b: 1, B: 2, a: 3, "é": 4, Z: 5 }), '{"B":2,"Z":5,"a":3,"b":1,"é":4}');
});

test("canonicalJson keeps a __proto__ key that JSON.parse made", () => {
  const value = JSON.parse('{"b":2,"__proto__":1}');
  assert.equal(canonicalJson(value), '{"__proto__":1,"b":2}');
});

test("canonicalJson rejects values that JSON cannot hold", () => {
  for (const bad of [undefined, () => 1, Number.NaN, Number.POSITIVE_INFINITY, 1n, Symbol("x"), { a: undefined }, [undefined], new Date(0)]) {
    assert.throws(() => canonicalJson(bad), TypeError);
  }
});

test("property: canonicalJson is stable after a parse", async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      const text = canonicalJson(value);
      return canonicalJson(JSON.parse(text)) === text;
    }),
    { numRuns: 1_000 },
  );
});

test("property: canonicalJson does not depend on the order of keys", async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => canonicalJson(reverseKeys(value)) === canonicalJson(value)),
    { numRuns: 1_000 },
  );
});

test("property: canonicalJson holds the same data as JSON.stringify", async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      assert.deepEqual(JSON.parse(canonicalJson(value)), JSON.parse(JSON.stringify(value)));
    }),
    { numRuns: 1_000 },
  );
});

test("canonicalJson rejects a sparse array", () => {
  assert.throws(() => canonicalJson([, 1]), TypeError);
});

test("canonicalJson rejects a cyclic value with TypeError", () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), TypeError);
  const list = [];
  list.push(list);
  assert.throws(() => canonicalJson(list), TypeError);
});

test("canonicalJson accepts the same object twice when it is not a cycle", () => {
  const shared = { a: 1 };
  assert.equal(canonicalJson({ x: shared, y: shared }), '{"x":{"a":1},"y":{"a":1}}');
});

test("a string or a key with a lone surrogate is refused, as RFC 8785 requires", () => {
  for (const value of ["\ud800", "a\udc00b", ["\udfff"], { city: "Kyiv\ud83d" }, { "\ud800": 1 }]) {
    assert.throws(() => canonicalJson(value), TypeError);
    assert.throws(() => canonicalize(value));
  }
  // A full pair is a normal character.
  assert.equal(canonicalJson({ title: "\ud83d\ude00" }), canonicalize({ title: "\ud83d\ude00" }));
});
