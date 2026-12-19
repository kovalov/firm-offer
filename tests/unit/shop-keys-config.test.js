// The pinned shop keys of the Worker (SHOP_KEYS in worker/wrangler.toml) must be valid public
// Ed25519 JWK Sets for bare https shop origins. scripts/live-check.mjs compares them with the
// keys of the live shops.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const TOML = readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8");

test("SHOP_KEYS pins a public Ed25519 key for Volta Audio and Northbeam", () => {
  const text = TOML.match(/^SHOP_KEYS\s*=\s*'(.*)'\s*$/m)?.[1];
  assert.ok(text, "SHOP_KEYS is a single-quoted string in [vars]");
  const pinned = JSON.parse(text);
  assert.deepEqual(Object.keys(pinned).sort(), ["https://northbeam-electronics.pages.dev", "https://voltaudio-shop.pages.dev"]);
  for (const [origin, set] of Object.entries(pinned)) {
    assert.equal(new URL(origin).origin, origin);
    assert.equal(set.keys.length, 1);
    const [key] = set.keys;
    assert.deepEqual(Object.keys(key).sort(), ["crv", "kid", "kty", "x"], `${origin}: a public key has no "d"`);
    assert.equal(key.kty, "OKP");
    assert.equal(key.crv, "Ed25519");
    assert.match(key.x, /^[A-Za-z0-9_-]{43}$/);
  }
});
