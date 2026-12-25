import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as fc from "fast-check";
import { signStatement } from "../../shared/offer.js";
import { checkOffer, offerLink, parseOfferInput } from "../../shared/offer-verify.js";

const SHOP = "https://voltaudio-shop.pages.dev";
const OTHER_SHOP = "https://northbeam-electronics.pages.dev";
const NOW = new Date("2026-12-01T10:05:00.000Z");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const refArbitrary = fc
  .array(fc.constantFrom(...ALPHABET), { minLength: 8, maxLength: 8 })
  .map((chars) => chars.join(""));

async function makeKeyPair(kid) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateJwk, publicJwk: { kid, kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x } };
}

function offerStatement(changes = {}) {
  return {
    v: 1,
    kind: "offer",
    ref: "7KQ2MXRA",
    shop: SHOP,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Kyiv",
    delivery_date: "2026-12-04",
    issued_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-01T10:30:00.000Z",
    alternative: null,
    ...changes,
  };
}

let k1;
let keys;
let envelope;

before(async () => {
  k1 = await makeKeyPair("k1");
  keys = { keys: [k1.publicJwk] };
  envelope = await signStatement(offerStatement(), k1.privateJwk, "k1");
});

/**
 * Readers that answer as a shop does. Each call is recorded.
 */
function shopReaders({ offers = {}, keySets = { [SHOP]: () => keys }, failRead = false } = {}) {
  const calls = [];
  return {
    calls,
    readOffer: async (origin, ref) => {
      calls.push(["offer", origin, ref]);
      if (failRead) throw new Error("The bridge did not answer.");
      return offers[`${origin} ${ref}`] ?? { found: false };
    },
    readKeys: async (origin) => {
      calls.push(["keys", origin]);
      return keySets[origin]?.() ?? null;
    },
  };
}

// parseOfferInput

test("parseOfferInput reads an envelope from JSON text", () => {
  const parsed = parseOfferInput(`  ${JSON.stringify(envelope)}\n`);
  assert.deepEqual(parsed, { kind: "envelope", envelope });
});

test("parseOfferInput refuses JSON that is not an envelope", () => {
  assert.deepEqual(parseOfferInput("{not json"), { kind: "invalid", reason: "bad_json" });
  assert.deepEqual(parseOfferInput("[1,2]"), { kind: "invalid", reason: "not_an_envelope" });
  assert.deepEqual(parseOfferInput('{"statement":"x"}'), { kind: "invalid", reason: "not_an_envelope" });
});

test("parseOfferInput reads the shop origin and the reference from an offer link", () => {
  assert.deepEqual(parseOfferInput(`${SHOP}/api/offers/7KQ2MXRA`), { kind: "link", origin: SHOP, ref: "7KQ2MXRA" });
  // Lower case and a trailing slash are typing mistakes, not other offers.
  assert.deepEqual(parseOfferInput(`${SHOP}/api/offers/7kq2mxra/`), { kind: "link", origin: SHOP, ref: "7KQ2MXRA" });
});

test("parseOfferInput reads the offer link inside a link to the check page", () => {
  const page = `https://firm-offer.pages.dev/verify.html?offer=${encodeURIComponent(`${SHOP}/api/offers/7KQ2MXRA`)}`;
  assert.deepEqual(parseOfferInput(page), { kind: "link", origin: SHOP, ref: "7KQ2MXRA" });
});

test("parseOfferInput refuses links that are not offer links", () => {
  const refused = [
    "",
    "   ",
    "7KQ2MXRA",
    `${SHOP}/api/offers/`,
    `${SHOP}/api/offers/7KQ2MXR`,
    `${SHOP}/api/offers/7KQ2MXRA/extra`,
    `${SHOP}/offers/7KQ2MXRA`,
    `http://voltaudio-shop.pages.dev/api/offers/7KQ2MXRA`,
    `ftp://voltaudio-shop.pages.dev/api/offers/7KQ2MXRA`,
    `https://user:pass@voltaudio-shop.pages.dev/api/offers/7KQ2MXRA`,
    `${SHOP}/api/offers/7KQ2MXRA?x=1`,
    `${SHOP}/api/offers/7KQ2MXRA#x`,
    `javascript:alert(1)`,
    `https://firm-offer.pages.dev/verify.html?offer=${encodeURIComponent("https://firm-offer.pages.dev/verify.html?offer=x")}`,
  ];
  for (const text of refused) {
    assert.deepEqual(parseOfferInput(text), { kind: "invalid", reason: "not_an_offer_link" }, text);
  }
});

test("parseOfferInput accepts http for a shop on this computer only when the page allows it", () => {
  const local = { allowLocalHttp: true };
  assert.deepEqual(parseOfferInput("http://127.0.0.1:8791/api/offers/7KQ2MXRA", local), {
    kind: "link",
    origin: "http://127.0.0.1:8791",
    ref: "7KQ2MXRA",
  });
  assert.equal(parseOfferInput("http://localhost:8791/api/offers/7KQ2MXRA", local).kind, "link");
  // The deployed page refuses http, also for this computer.
  assert.equal(parseOfferInput("http://127.0.0.1:8791/api/offers/7KQ2MXRA").kind, "invalid");
});

test("parseOfferInput refuses a link whose origin differs from the text that the visitor sees", () => {
  const hidden = [
    // Line breaks and tabs inside the host: the URL parser removes them.
    "https://voltaudio-shop.pages.dev\n\n\n\n\n\n.evil.example/api/offers/7KQ2MXRA",
    "https://voltaudio-shop.pages.dev\t.evil.example/api/offers/7KQ2MXRA",
    // U+3002 becomes a dot in the host.
    "https://voltaudio-shop\u3002evil.example/api/offers/7KQ2MXRA",
    // A host in other letters becomes punycode.
    "https://v\u043eltaudio-shop.pages.dev/api/offers/7KQ2MXRA",
  ];
  for (const text of hidden) {
    assert.deepEqual(parseOfferInput(text), { kind: "invalid", reason: "not_an_offer_link" }, JSON.stringify(text));
    const page = `https://firm-offer.pages.dev/verify.html?offer=${encodeURIComponent(text)}`;
    assert.deepEqual(parseOfferInput(page), { kind: "invalid", reason: "not_an_offer_link" }, JSON.stringify(page));
  }
});

test("parseOfferInput refuses text that is not a string", () => {
  assert.deepEqual(parseOfferInput(undefined), { kind: "invalid", reason: "not_an_offer_link" });
  assert.deepEqual(parseOfferInput(42), { kind: "invalid", reason: "not_an_offer_link" });
});

test("offerLink and parseOfferInput give back the same origin and reference", () => {
  const origin = fc.oneof(
    fc.domain().map((host) => `https://${host}`),
    fc.integer({ min: 1, max: 65535 }).map((port) => `http://127.0.0.1:${port}`),
  );
  fc.assert(
    fc.property(origin, refArbitrary, (shopOrigin, ref) => {
      const normalized = new URL(shopOrigin).origin;
      assert.deepEqual(parseOfferInput(offerLink(normalized, ref), { allowLocalHttp: true }), { kind: "link", origin: normalized, ref });
    }),
  );
});

test("parseOfferInput never throws", () => {
  fc.assert(
    fc.property(fc.string(), (text) => {
      const parsed = parseOfferInput(text);
      assert.ok(["envelope", "link", "invalid"].includes(parsed.kind));
    }),
  );
});

// checkOffer with a link

test("checkOffer confirms a signed offer that it reads from the shop by link", async () => {
  const readers = shopReaders({ offers: { [`${SHOP} 7KQ2MXRA`]: envelope } });
  const result = await checkOffer({ kind: "link", origin: SHOP, ref: "7KQ2MXRA" }, { ...readers, now: NOW });
  assert.equal(result.state, "confirmed");
  assert.equal(result.signatureValid, true);
  assert.equal(result.shop, SHOP);
  assert.equal(result.ref, "7KQ2MXRA");
  assert.equal(result.keyUrl, `${SHOP}/.well-known/firm-offer-key.json`);
  assert.deepEqual(result.key, { kid: "k1", x: k1.publicJwk.x });
  assert.deepEqual(result.statement, offerStatement());
  assert.deepEqual(result.envelope, envelope);
  assert.deepEqual(readers.calls, [
    ["offer", SHOP, "7KQ2MXRA"],
    ["keys", SHOP],
  ]);
});

test("checkOffer reports offer_not_found when the shop has no offer with the reference", async () => {
  const readers = shopReaders();
  const result = await checkOffer({ kind: "link", origin: SHOP, ref: "7KQ2MXRA" }, { ...readers, now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "offer_not_found");
  assert.equal(result.signatureValid, false);
  assert.deepEqual(readers.calls, [["offer", SHOP, "7KQ2MXRA"]]);
});

test("checkOffer reports offer_not_found when the shop answers with an offer for another reference", async () => {
  const readers = shopReaders({ offers: { [`${SHOP} 22222222`]: envelope } });
  const result = await checkOffer({ kind: "link", origin: SHOP, ref: "22222222" }, { ...readers, now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "offer_not_found");
});

test("checkOffer reports shop_unreachable when the shop does not answer", async () => {
  const readers = shopReaders({ failRead: true });
  const result = await checkOffer({ kind: "link", origin: SHOP, ref: "7KQ2MXRA" }, { ...readers, now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "shop_unreachable");
});

test("checkOffer reports key_unavailable when the shop publishes no key", async () => {
  const readers = shopReaders({ offers: { [`${SHOP} 7KQ2MXRA`]: envelope }, keySets: {} });
  const result = await checkOffer({ kind: "link", origin: SHOP, ref: "7KQ2MXRA" }, { ...readers, now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "key_unavailable");
});

test("checkOffer reports wrong_shop for an offer that another shop signed", async () => {
  // OTHER_SHOP serves the offer of SHOP and publishes the key of SHOP.
  const readers = shopReaders({ offers: { [`${OTHER_SHOP} 7KQ2MXRA`]: envelope }, keySets: { [OTHER_SHOP]: () => keys } });
  const result = await checkOffer({ kind: "link", origin: OTHER_SHOP, ref: "7KQ2MXRA" }, { ...readers, now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "wrong_shop");
});

// checkOffer with an envelope

test("checkOffer confirms a pasted envelope with the key from the shop in the statement", async () => {
  const readers = shopReaders();
  const result = await checkOffer({ kind: "envelope", envelope }, { ...readers, now: NOW });
  assert.equal(result.state, "confirmed");
  assert.equal(result.signatureValid, true);
  assert.equal(result.shop, SHOP);
  assert.equal(result.ref, "7KQ2MXRA");
  assert.deepEqual(readers.calls, [["keys", SHOP]]);
});

test("checkOffer reports bad_signature for a pasted envelope with a changed price", async () => {
  const changed = structuredClone(envelope);
  changed.statement.price.amount_minor = 100;
  const result = await checkOffer({ kind: "envelope", envelope: changed }, { ...shopReaders(), now: NOW });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "bad_signature");
  assert.equal(result.signatureValid, false);
  assert.equal(result.statement, undefined);
});

test("checkOffer asks no site when the shop in a pasted statement is not an origin", async () => {
  for (const shop of ["voltaudio-shop.pages.dev", `${SHOP}/`, "http://voltaudio-shop.pages.dev", "javascript:alert(1)", 7]) {
    const readers = shopReaders();
    const forged = { ...envelope, statement: { ...envelope.statement, shop } };
    const result = await checkOffer({ kind: "envelope", envelope: forged }, { ...readers, now: NOW });
    assert.equal(result.state, "unconfirmed", String(shop));
    assert.equal(result.reason, "wrong_shop", String(shop));
    assert.deepEqual(readers.calls, [], String(shop));
  }
});

test("checkOffer reports bad_signature for a malformed signature before it reads a key", async () => {
  for (const changes of [{ signature: "bad" }, { kid: 1 }, { signature: undefined }]) {
    const readers = shopReaders();
    const result = await checkOffer({ kind: "envelope", envelope: { ...envelope, ...changes } }, { ...readers, now: NOW });
    assert.equal(result.reason, "bad_signature", JSON.stringify(changes));
    assert.deepEqual(readers.calls, [], JSON.stringify(changes));
  }
});

test("checkOffer refuses a pasted offer of a shop on this computer unless the page allows it", async () => {
  const local = "http://127.0.0.1:8791";
  const signed = await signStatement(offerStatement({ shop: local }), k1.privateJwk, "k1");
  const readers = shopReaders({ keySets: { [local]: () => keys } });
  const refused = await checkOffer({ kind: "envelope", envelope: signed }, { ...readers, now: NOW });
  assert.equal(refused.reason, "wrong_shop");
  assert.deepEqual(readers.calls, []);
  const allowed = await checkOffer({ kind: "envelope", envelope: signed }, { ...readers, now: NOW, allowLocalHttp: true });
  assert.equal(allowed.state, "confirmed");
});

test("checkOffer reports a valid signature for an offer that expired", async () => {
  const later = new Date("2026-12-01T11:00:00.000Z");
  const result = await checkOffer({ kind: "envelope", envelope }, { ...shopReaders(), now: later });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "expired");
  assert.equal(result.signatureValid, true);
  // The statement is shown, because the signature is valid.
  assert.deepEqual(result.statement, offerStatement());
});

test("checkOffer reports out_of_stock for a signed out-of-stock statement", async () => {
  const statement = offerStatement({ kind: "out_of_stock", price: null, delivery_date: null });
  const signed = await signStatement(statement, k1.privateJwk, "k1");
  const result = await checkOffer({ kind: "envelope", envelope: signed }, { ...shopReaders(), now: NOW });
  assert.equal(result.state, "out_of_stock");
  assert.equal(result.signatureValid, true);
});

test("checkOffer confirms an offer with the draft delivery variant fields set and terms", async () => {
  const statement = offerStatement({ set: "22222222", terms: "express" });
  const signed = await signStatement(statement, k1.privateJwk, "k1");
  const result = await checkOffer({ kind: "envelope", envelope: signed }, { ...shopReaders(), now: NOW });
  assert.equal(result.state, "confirmed");
  assert.deepEqual(result.statement, statement);
});

test("checkOffer reports invalid input without a read", async () => {
  const readers = shopReaders();
  const result = await checkOffer({ kind: "invalid", reason: "bad_json" }, { ...readers, now: NOW });
  assert.deepEqual(result, { state: "invalid", reason: "bad_json", signatureValid: false });
  assert.deepEqual(readers.calls, []);
});

test("checkOffer does not confirm a delivery date before the day of the offer", async () => {
  const check = async (changes) => {
    const signed = await signStatement(offerStatement(changes), k1.privateJwk, "k1");
    return checkOffer({ kind: "envelope", envelope: signed }, { ...shopReaders(), now: NOW });
  };
  const result = await check({ delivery_date: "2026-01-12" });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.reason, "delivery_before_offer");
  // The signature is correct, so the page shows what the shop signed.
  assert.equal(result.signatureValid, true);
  assert.equal(result.statement.delivery_date, "2026-01-12");
  // At 10:00 UTC on 1 December it is still 30 November in the zone UTC-12.
  assert.equal((await check({ delivery_date: "2026-11-30" })).state, "confirmed");
  assert.equal((await check({ delivery_date: "2026-11-29" })).reason, "delivery_before_offer");
});

test("the time of an offer gives the reason before an impossible delivery date", async () => {
  const check = async (now) => {
    const signed = await signStatement(offerStatement({ delivery_date: "2026-01-12" }), k1.privateJwk, "k1");
    return (await checkOffer({ kind: "envelope", envelope: signed }, { ...shopReaders(), now })).reason;
  };
  assert.equal(await check(new Date(NOW.getTime() + 24 * 60 * 60 * 1000)), "expired");
  assert.equal(await check(new Date(NOW.getTime() - 24 * 60 * 60 * 1000)), "not_yet_valid");
});
