// The JWS signature of the A2A Agent Card (A2A 1.0.1, section 8.4).
//
// The signed content is the card without "signatures", in the RFC 8785 form. The payload is
// not in the JWS: AgentCardSignature has only "protected", "signature" and "header".
// The tests check the module against two other implementations: jose (JWS) and
// canonicalize (the RFC 8785 reference code).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import canonicalize from "canonicalize";
import * as fc from "fast-check";
import * as jose from "jose";
import { signAgentCard, verifyAgentCard } from "../../shared/agent-card-signature.js";
import { canonicalJson } from "../../shared/canonical-json.js";
import { environmentOrigins } from "../../scripts/origins.mjs";

const CARD_SOURCE = readFileSync(new URL("../../sites/compare/src/.well-known/agent-card.json", import.meta.url), "utf8");
const CONFIG = JSON.parse(readFileSync(new URL("../../sites.config.json", import.meta.url), "utf8"));
const PROD = environmentOrigins(CONFIG, "prod");
const CARD = JSON.parse(CARD_SOURCE.replace(/\{\{origin:([a-z0-9_-]+)\}\}/g, (_, name) => PROD[name]));
const KID = "ledger-1";
const JKU = `${PROD.compare}/.well-known/jwks.json`;

const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const PRIVATE = await crypto.subtle.exportKey("jwk", pair.privateKey);
const PUBLIC = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: KID };
const JWKS = { keys: [PUBLIC] };

function decodeJson(base64url) {
  return JSON.parse(Buffer.from(base64url, "base64url").toString("utf8"));
}

function withoutSignatures(card) {
  const { signatures, ...rest } = card;
  return rest;
}

/** Copy a JSON value with the keys of each object in reverse order. */
function reversed(value) {
  if (Array.isArray(value)) return value.map(reversed);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reversed(value[key])]));
}

/** List the paths of all leaf values of a JSON value. */
function leafPaths(value, path = []) {
  if (value === null || typeof value !== "object") return [path];
  const keys = Array.isArray(value) ? value.map((_, i) => i) : Object.keys(value);
  return keys.flatMap((key) => leafPaths(value[key], [...path, key]));
}

function changeAt(card, path) {
  const copy = structuredClone(card);
  let parent = copy;
  for (const key of path.slice(0, -1)) parent = parent[key];
  const last = path.at(-1);
  const old = parent[last];
  parent[last] = typeof old === "string" ? `${old}x` : typeof old === "boolean" ? !old : typeof old === "number" ? old + 1 : "x";
  return copy;
}

const signed = await signAgentCard(CARD, PRIVATE, { kid: KID, jku: JKU });

describe("Agent Card signature", () => {
  test("a signed card verifies with the public key", async () => {
    assert.deepEqual(await verifyAgentCard(signed, JWKS), { ok: true, kid: KID });
  });

  test("the card keeps its fields and gets one signature with protected and signature only", () => {
    assert.deepEqual(withoutSignatures(signed), CARD);
    assert.equal(signed.signatures.length, 1);
    assert.deepEqual(Object.keys(signed.signatures[0]).sort(), ["protected", "signature"]);
  });

  test("the protected header is EdDSA, JOSE, kid and jku", () => {
    assert.deepEqual(decodeJson(signed.signatures[0].protected), { alg: "EdDSA", typ: "JOSE", kid: KID, jku: JKU });
  });

  test("jose verifies the signature over the RFC 8785 form of the card without signatures", async () => {
    const [{ protected: header, signature }] = signed.signatures;
    const key = await jose.importJWK(PUBLIC, "EdDSA");
    const payload = canonicalize(withoutSignatures(signed));
    const result = await jose.flattenedVerify({ protected: header, signature, payload: Buffer.from(payload).toString("base64url") }, key);
    assert.equal(new TextDecoder().decode(result.payload), payload);
  });

  test("a card signed again replaces the old signatures", async () => {
    const again = await signAgentCard(signed, PRIVATE, { kid: KID, jku: JKU });
    assert.equal(again.signatures.length, 1);
    assert.deepEqual(await verifyAgentCard(again, JWKS), { ok: true, kid: KID });
  });

  test("canonicalJson gives the same text as the RFC 8785 reference code", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => canonicalJson(value) === canonicalize(value)),
      { numRuns: 500 },
    );
  });

  test("a card with its keys in another order still verifies", async () => {
    assert.deepEqual(await verifyAgentCard(reversed(signed), JWKS), { ok: true, kid: KID });
  });

  test("a change to any field of the card fails", async () => {
    const paths = leafPaths(CARD);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...paths), async (path) => {
        const changed = { ...changeAt(CARD, path), signatures: signed.signatures };
        const result = await verifyAgentCard(changed, JWKS);
        return result.ok === false && result.reason === "bad_signature";
      }),
      { numRuns: Math.min(paths.length, 200) },
    );
  });

  test("an added field fails", async () => {
    const result = await verifyAgentCard({ ...signed, iconUrl: "https://example.com/x.png" }, JWKS);
    assert.deepEqual(result, { ok: false, reason: "bad_signature" });
  });

  test("a card without signatures fails", async () => {
    assert.deepEqual(await verifyAgentCard(CARD, JWKS), { ok: false, reason: "no_signature" });
    assert.deepEqual(await verifyAgentCard({ ...CARD, signatures: [] }, JWKS), { ok: false, reason: "no_signature" });
  });

  test("an unknown kid fails", async () => {
    const other = { keys: [{ ...PUBLIC, kid: "other" }] };
    assert.deepEqual(await verifyAgentCard(signed, other), { ok: false, reason: "unknown_kid" });
  });

  test("another key with the same kid fails", async () => {
    const otherPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const otherPublic = { ...(await crypto.subtle.exportKey("jwk", otherPair.publicKey)), kid: KID };
    assert.deepEqual(await verifyAgentCard(signed, { keys: [otherPublic] }), { ok: false, reason: "bad_signature" });
  });

  test("a header with alg none or without kid fails", async () => {
    const [{ signature }] = signed.signatures;
    for (const header of [{ alg: "none", typ: "JOSE", kid: KID }, { alg: "EdDSA", typ: "JOSE" }, "not json"]) {
      const text = typeof header === "string" ? header : JSON.stringify(header);
      const card = { ...CARD, signatures: [{ protected: Buffer.from(text).toString("base64url"), signature }] };
      assert.deepEqual(await verifyAgentCard(card, JWKS), { ok: false, reason: "bad_header" }, text);
    }
  });

  test("one good signature among bad ones is enough", async () => {
    const bad = { protected: signed.signatures[0].protected, signature: "A".repeat(86) };
    const card = { ...signed, signatures: [bad, ...signed.signatures] };
    assert.deepEqual(await verifyAgentCard(card, JWKS), { ok: true, kid: KID });
  });

  test("the production card has no default values that A2A 8.4.1 would remove", () => {
    // A verifier removes fields with default values before it canonicalizes. A field that is
    // "", [], 0 or false is removed unless it is REQUIRED or "optional" in a2a.proto. The
    // capabilities fields are "optional bool" in a2a.proto v1.0.1, so they stay.
    for (const path of leafPaths(CARD)) {
      let value = CARD;
      for (const key of path) value = value[key];
      const name = path.join(".");
      assert.notEqual(value, "", name);
      assert.notEqual(value, 0, name);
      if (value === false) assert.equal(path[0], "capabilities", name);
    }
    const emptyArrays = [];
    JSON.stringify(CARD, (key, value) => {
      if (Array.isArray(value) && value.length === 0) emptyArrays.push(key);
      return value;
    });
    assert.deepEqual(emptyArrays, []);
  });

  test("the private key is not in the signed card", () => {
    assert.doesNotMatch(JSON.stringify(signed), new RegExp(PRIVATE.d));
  });
});
