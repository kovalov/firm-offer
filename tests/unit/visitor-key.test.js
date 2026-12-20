import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { visitorKey } from "../../shared/visitor-key.js";

test("visitorKey keeps an IPv4 address as it is", () => {
  assert.equal(visitorKey("203.0.113.9"), "203.0.113.9");
  assert.equal(visitorKey("unknown"), "unknown");
});

test("visitorKey gives the IPv4 address of an IPv4-mapped IPv6 address", () => {
  assert.equal(visitorKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.notEqual(visitorKey("::ffff:203.0.113.9"), visitorKey("::ffff:203.0.113.10"));
});

test("visitorKey gives the /64 prefix of an IPv6 address", () => {
  assert.equal(visitorKey("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(visitorKey("2001:0DB8:0001:0002:abcd:0:0:9"), "2001:db8:1:2::/64");
  assert.equal(visitorKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(visitorKey("::1"), "0:0:0:0::/64");
  assert.equal(visitorKey("fe80::"), "fe80:0:0:0::/64");
});

const group = fc.integer({ min: 0, max: 0xffff });
const address = fc.array(group, { minLength: 8, maxLength: 8 });

// Write the eight groups in full, or with the longest run of zero groups as "::".
function format(groups, compress, pad) {
  const parts = groups.map((g) => (pad ? g.toString(16).padStart(4, "0") : g.toString(16)));
  if (!compress) return parts.join(":");
  let best = [-1, 0];
  for (let i = 0; i < 8; i++) {
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > best[1]) best = [i, j - i];
  }
  if (best[1] < 2) return parts.join(":");
  return `${parts.slice(0, best[0]).join(":")}::${parts.slice(best[0] + best[1]).join(":")}`;
}

test("visitorKey is the same for every address in one /64 and in every notation", async () => {
  await fc.assert(
    fc.property(address, address, fc.boolean(), fc.boolean(), fc.boolean(), (a, b, compressA, compressB, pad) => {
      const second = [...a.slice(0, 4), ...b.slice(4)];
      assert.equal(visitorKey(format(a, compressA, pad)), visitorKey(format(second, compressB, !pad)));
    }),
  );
});

test("visitorKey differs when the first 64 bits differ", async () => {
  await fc.assert(
    fc.property(address, address, fc.boolean(), (a, b, compress) => {
      fc.pre(a.slice(0, 4).join() !== b.slice(0, 4).join());
      assert.notEqual(visitorKey(format(a, compress, false)), visitorKey(format(b, compress, false)));
    }),
  );
});
