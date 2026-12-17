// Make an Ed25519 signing key for a shop.
//
// Usage:
//   node scripts/gen-shop-key.mjs <site> [--force]   write <site dir>/.dev.vars for local runs
//   node scripts/gen-shop-key.mjs --print            print one private JWK for "wrangler pages secret put"
//
// .dev.vars gets OFFER_SIGNING_JWK and SHOP_ORIGIN (the local origin from sites.config.json).
// The script does not replace an existing .dev.vars unless you give --force.
// Git ignores .dev.vars. Never commit a private key.

import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Make a new key. Return the private JWK with only kty, crv, x and d.
 */
export async function newSigningJwk() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const { kty, crv, x, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { kty, crv, x, d };
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function main(argv) {
  if (argv.includes("--print")) {
    console.log(JSON.stringify(await newSigningJwk()));
    return;
  }
  const siteName = argv.find((arg) => !arg.startsWith("--"));
  if (!siteName) throw new Error("Usage: node scripts/gen-shop-key.mjs <site> [--force] | --print");
  const config = JSON.parse(await readFile(path.join(ROOT, "sites.config.json"), "utf8"));
  const site = config.sites[siteName];
  const origin = config.environments.local[siteName];
  if (!site || !origin) throw new Error(`Unknown site "${siteName}".`);
  const file = path.join(ROOT, site.dir, ".dev.vars");
  if ((await exists(file)) && !argv.includes("--force")) {
    console.log(`${file} exists. The script did not change it. Give --force to replace it.`);
    return;
  }
  const jwk = JSON.stringify(await newSigningJwk());
  await writeFile(file, `OFFER_SIGNING_JWK='${jwk}'\nSHOP_ORIGIN=${origin}\n`, { mode: 0o600 });
  console.log(`Wrote ${file}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`gen-shop-key failed: ${error.message}`);
    process.exit(1);
  }
}
