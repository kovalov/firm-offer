// OFFER.md must agree with the reference code. This test reads the test vector from OFFER.md
// and checks it with shared/offer.js and shared/canonical-json.js.

import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import canonicalize from "canonicalize";
import { canonicalJson } from "../../shared/canonical-json.js";
import { signStatement, verifyEnvelope } from "../../shared/offer.js";

const SPEC = await readFile(new URL("../../OFFER.md", import.meta.url), "utf8");
const SHOP = "https://shop.example";

/**
 * Read the JSON code block that follows the marker <!-- test-vector:<name> -->.
 */
function vector(name) {
  const match = SPEC.match(new RegExp(`<!-- test-vector:${name} -->\\s*\`\`\`json\\n([\\s\\S]*?)\\n\`\`\``));
  assert.ok(match, `OFFER.md has no test vector "${name}"`);
  return JSON.parse(match[1]);
}

const privateKey = vector("private-key");
const keys = vector("keys");
const envelope = vector("envelope");

test("the canonical text in OFFER.md is the canonical JSON of the test statement", () => {
  const text = canonicalJson(envelope.statement);
  assert.ok(SPEC.includes(`\`\`\`text\n${text}\n\`\`\``), "OFFER.md must show this canonical text");
});

test("the RFC 8785 reference code gives the same canonical text as OFFER.md", () => {
  const text = canonicalize(envelope.statement);
  assert.ok(SPEC.includes(`\`\`\`text\n${text}\n\`\`\``), "OFFER.md must show the RFC 8785 text");
  assert.match(SPEC, /RFC 8785/, "OFFER.md must name RFC 8785");
});

test("code other than shared/offer.js verifies the test signature over the RFC 8785 text", () => {
  // node:crypto with the key file of the vector, not WebCrypto through shared/offer.js.
  const key = createPublicKey({ key: keys.keys[0], format: "jwk" });
  const data = Buffer.from(canonicalize(envelope.statement), "utf8");
  const signature = Buffer.from(envelope.signature, "base64url");
  assert.equal(verify(null, data, key, signature), true);
  const changed = Buffer.from(canonicalize({ ...envelope.statement, ref: "22222222" }), "utf8");
  assert.equal(verify(null, changed, key, signature), false);
});

test("the test key gives the signature of the test vector", async () => {
  const signed = await signStatement(envelope.statement, privateKey, "k1");
  assert.equal(signed.signature, envelope.signature);
  assert.equal(keys.keys[0].x, privateKey.x);
});

test("the expected results of the test vector hold", async () => {
  const at = (time) => new Date(time);
  const check = (value, options = {}) =>
    verifyEnvelope(value, { expectedShop: SHOP, keys, now: at("2027-01-10T10:05:00Z"), ...options });

  assert.equal((await check(envelope)).state, "confirmed");
  assert.deepEqual(await check(envelope, { now: at("2027-01-10T10:30:00Z") }), { state: "unconfirmed", reason: "expired" });

  const changed = structuredClone(envelope);
  changed.statement.price.amount_minor = 17900;
  assert.deepEqual(await check(changed), { state: "unconfirmed", reason: "bad_signature" });

  assert.deepEqual(await check(envelope, { expectedShop: "https://other.example" }), { state: "unconfirmed", reason: "wrong_shop" });
});

test("the key file of the test vector has no private part", () => {
  for (const key of keys.keys) assert.equal(Object.hasOwn(key, "d"), false);
});
