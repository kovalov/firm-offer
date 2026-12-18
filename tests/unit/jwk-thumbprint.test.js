import assert from "node:assert/strict";
import { test } from "node:test";
import { jwkThumbprint, keyForKid } from "../../shared/jwk-thumbprint.js";

// RFC 8037, appendix A.3: the JWK thumbprint of the example Ed25519 key.
const RFC_X = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
const RFC_THUMBPRINT = "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k";

test("thumbprint of the RFC 8037 appendix A.3 key", async () => {
  assert.equal(await jwkThumbprint({ kty: "OKP", crv: "Ed25519", x: RFC_X }), RFC_THUMBPRINT);
});

test("thumbprint ignores kid, use and other members", async () => {
  assert.equal(await jwkThumbprint({ kid: "k1", use: "sig", alg: "EdDSA", kty: "OKP", crv: "Ed25519", x: RFC_X }), RFC_THUMBPRINT);
});

test("thumbprint refuses a key that is not Ed25519", async () => {
  await assert.rejects(jwkThumbprint({ kty: "EC", crv: "P-256", x: RFC_X }), TypeError);
  await assert.rejects(jwkThumbprint({ kty: "OKP", crv: "Ed25519" }), TypeError);
  await assert.rejects(jwkThumbprint(null), TypeError);
});

test("keyForKid picks the key with the same kid, not the first key", () => {
  const k0 = { kid: "k0", kty: "OKP", crv: "Ed25519", x: "a" };
  const k1 = { kid: "k1", kty: "OKP", crv: "Ed25519", x: "b" };
  assert.equal(keyForKid({ keys: [k0, k1] }, "k1"), k1);
  assert.equal(keyForKid({ keys: [k0, k1] }, "k9"), null);
  assert.equal(keyForKid({ keys: "k1" }, "k1"), null);
  assert.equal(keyForKid(null, "k1"), null);
});
