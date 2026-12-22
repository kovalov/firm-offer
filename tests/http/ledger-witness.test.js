// HTTP test for scripts/ledger-witness.mjs with the real check (scripts/verify-ledger.mjs)
// against a Worker in "wrangler dev". The test rewrites the chain in the local D1 database, as
// a dishonest operator could, and expects the witness to find it.

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { witness } from "../../scripts/ledger-witness.mjs";
import { signStatement } from "../../shared/offer.js";
import { newRef } from "../../shared/ref.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const COMPARE = "http://localhost:8788";
const SHOP = "https://shop.example";
const MINUTE_MS = 60_000;

describe("scripts/ledger-witness.mjs", () => {
  let shopJwk;
  let worker;
  let dir;
  let folder;
  let keyFile;

  before(async () => {
    shopJwk = await newSigningJwk();
    const ledgerJwk = await newSigningJwk();
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk),
      SHOP_KEYS: JSON.stringify({ [SHOP]: { keys: [{ kid: "k1", kty: "OKP", crv: "Ed25519", x: shopJwk.x }] } }),
    });
    dir = await mkdtemp(path.join(os.tmpdir(), "ledger-witness-test-"));
    folder = path.join(dir, "checkpoints");
    keyFile = path.join(dir, "ledger-key.json");
    await writeFile(keyFile, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] }));
  });

  after(async () => {
    await worker?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function recordPromise() {
    const now = Date.now();
    const statement = {
      v: 1, kind: "offer", ref: newRef(), shop: SHOP, item: { id: "sx-200", title: "Sonar SX-200" },
      price: { amount_minor: 18900, currency: "EUR" }, city: "Kyiv", delivery_date: "2026-12-22",
      issued_at: new Date(now - MINUTE_MS).toISOString(), expires_at: new Date(now + 29 * MINUTE_MS).toISOString(), alternative: null,
    };
    const envelope = await signStatement(statement, shopJwk, "k1");
    const response = await fetch(`${worker.origin}/ledger/promises`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: COMPARE },
      body: JSON.stringify({ envelope }),
    });
    assert.equal(response.status, 201, await response.clone().text());
  }

  async function run() {
    const lines = [];
    const { code } = await witness(folder, [worker.origin, "--key", keyFile], { retryMs: 0, print: (line) => lines.push(line) });
    return { code, output: lines.join("\n") };
  }

  test("the witness saves each new size and finds a chain that the operator built again", async () => {
    await recordPromise();
    await recordPromise();
    const first = await run();
    assert.equal(first.code, 0, first.output);
    assert.deepEqual(await readdir(folder), ["000000000002.json"]);

    // A new promise: the old entries are still at the start of the chain.
    await recordPromise();
    const second = await run();
    assert.equal(second.code, 0, second.output);
    assert.match(second.output, /still starts with the 2 entries/);
    assert.deepEqual((await readdir(folder)).sort(), ["000000000002.json", "000000000003.json"]);

    // No new entry: no new file.
    assert.equal((await run()).code, 0);
    assert.equal((await readdir(folder)).length, 2);

    // The operator changes a price and deletes the chain. The Worker builds a new, valid chain.
    const [row] = await worker.query("SELECT id, statement FROM promises ORDER BY id LIMIT 1");
    const changed = JSON.stringify({ ...JSON.parse(row.statement), price: { amount_minor: 100, currency: "EUR" } });
    await worker.query(`UPDATE promises SET statement = '${changed.replaceAll("'", "''")}' WHERE id = ${row.id}`);
    await worker.query("DELETE FROM ledger_entries");
    const rewritten = await run();
    assert.equal(rewritten.code, 1, rewritten.output);
    assert.match(rewritten.output, /FAIL: since_mismatch at seq 3/);

    // More entries do not hide the change.
    await recordPromise();
    const later = await run();
    assert.equal(later.code, 1, later.output);
    assert.equal((await readdir(folder)).length, 2);
  });
});
