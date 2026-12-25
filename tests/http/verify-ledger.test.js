// HTTP tests for scripts/verify-ledger.mjs. The script runs as a child process against a
// Worker in "wrangler dev" that has a ledger key. The tests change the local D1 database
// behind the Worker, as a dishonest operator could, and expect the script to find it.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { signAnswer, signStatement, signStockChange } from "../../shared/offer.js";
import { entryHash, signCheckpoint } from "../../shared/ledger-chain.js";
import { newRef } from "../../shared/ref.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts/verify-ledger.mjs");
const COMPARE = "http://localhost:8788";
const MINUTE_MS = 60_000;

function runScript(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: ROOT }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr, last: stdout.trim().split("\n").at(-1) });
    });
  });
}

async function startKeyServer() {
  const jwk = await newSigningJwk();
  const body = JSON.stringify({ keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] });
  const server = http.createServer((request, response) => {
    response.writeHead(request.url === "/.well-known/firm-offer-key.json" ? 200 : 404, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { jwk, origin: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((resolve) => server.close(resolve)) };
}

describe("scripts/verify-ledger.mjs", () => {
  let shop;
  let worker;
  let ledgerJwk;
  let dir;
  let keyFile;

  before(async () => {
    shop = await startKeyServer();
    ledgerJwk = await newSigningJwk();
    worker = await startWorker({ COMPARE_ORIGINS: COMPARE, ALLOW_LOCAL_HTTP_SHOPS: "true", LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk) });
    dir = await mkdtemp(path.join(os.tmpdir(), "verify-ledger-"));
    keyFile = path.join(dir, "ledger-key.json");
    await writeFile(keyFile, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] }));
    // Three promises: one kept, one broken, one open.
    for (const answer of [{ kind: "reservation", reservation_id: "RSV-1" }, { kind: "reservation_refused", reason: "out_of_stock" }, null]) {
      const now = Date.now();
      const statement = {
        v: 1, kind: "offer", ref: newRef(), shop: shop.origin, item: { id: "sx-200", title: "Sonar SX-200" },
        price: { amount_minor: 18900, currency: "EUR" }, city: "Kyiv", delivery_date: "2036-12-22",
        issued_at: new Date(now - MINUTE_MS).toISOString(), expires_at: new Date(now + 29 * MINUTE_MS).toISOString(), alternative: null,
      };
      const envelope = await signStatement(statement, shop.jwk, "k1");
      const post = (route, body) => fetch(`${worker.origin}${route}`, { method: "POST", headers: { "content-type": "application/json", Origin: COMPARE }, body: JSON.stringify(body) });
      assert.equal((await post("/ledger/promises", { envelope })).status, 201);
      if (answer) {
        const signed = await signAnswer({ v: 1, ref: statement.ref, shop: shop.origin, answered_at: new Date().toISOString(), ...answer }, shop.jwk, "k1");
        assert.equal((await post("/ledger/answers", { answer: signed })).status, 200);
      }
    }
  });

  after(async () => {
    await worker?.stop();
    await shop?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("an honest ledger gives OK and the saved checkpoint is the live one", async () => {
    const saved = path.join(dir, "checkpoint.json");
    const result = await runScript([worker.origin, "--key", keyFile, "--save", saved]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.last, /^OK: 5 entries, head [0-9a-f]{64}$/);
    const checkpoint = JSON.parse(await readFile(saved, "utf8"));
    assert.equal(checkpoint.statement.size, 5);
    assert.equal(result.last.endsWith(checkpoint.statement.head), true);
  });

  // Serve the ledger, but give a genuine checkpoint of the first two entries for the first `times` reads.
  async function startOldCheckpointProxy(times) {
    const { entries } = await (await fetch(`${worker.origin}/ledger/entries`)).json();
    const statement = { v: 1, kind: "ledger_checkpoint", log: "firm-offer-ledger", size: 2, head: entries[1].hash, issued_at: new Date().toISOString() };
    const old = JSON.stringify(await signCheckpoint(statement, ledgerJwk, "l1"));
    let reads = 0;
    const server = http.createServer(async (request, response) => {
      const isOld = request.url === "/ledger/checkpoint" && (reads += 1) <= times;
      const body = isOld ? old : await (await fetch(`${worker.origin}${request.url}`)).text();
      response.writeHead(200, { "content-type": "application/json" }).end(body);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { origin: `http://127.0.0.1:${server.address().port}`, size: entries.length, stop: () => new Promise((resolve) => server.close(resolve)) };
  }

  test("entries that the signed checkpoint does not cover give FAIL checkpoint_behind and save nothing", async () => {
    const proxy = await startOldCheckpointProxy(Infinity);
    const file = path.join(dir, "behind.json");
    try {
      const { code, last } = await runScript([proxy.origin, "--key", keyFile, "--save", file]);
      assert.equal(last, `FAIL: checkpoint_behind (it covers 2 of ${proxy.size} entries)`);
      assert.equal(code, 1);
      await assert.rejects(readFile(file), { code: "ENOENT" });
    } finally {
      await proxy.stop();
    }
  });

  test("a new entry between the read of the checkpoint and the read of the chain gives OK", async () => {
    const proxy = await startOldCheckpointProxy(1);
    const file = path.join(dir, "race.json");
    try {
      const { code, last, stdout } = await runScript([proxy.origin, "--key", keyFile, "--save", file]);
      assert.equal(code, 0, stdout);
      assert.match(last, new RegExp(`^OK: ${proxy.size} entries, head `));
      assert.equal(JSON.parse(await readFile(file, "utf8")).statement.size, proxy.size);
    } finally {
      await proxy.stop();
    }
  });

  test("another pinned key gives FAIL key_mismatch", async () => {
    const other = await newSigningJwk();
    const wrong = path.join(dir, "wrong-key.json");
    await writeFile(wrong, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: other.x }] }));
    const result = await runScript([worker.origin, "--key", wrong]);
    assert.equal(result.code, 1);
    assert.equal(result.last, "FAIL: key_mismatch");
  });

  test("a served key set with an extra key gives FAIL key_mismatch", async () => {
    const pinnedTwo = path.join(dir, "two-keys.json");
    const other = await newSigningJwk();
    await writeFile(pinnedTwo, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }, { kid: "l2", kty: "OKP", crv: "Ed25519", x: other.x }] }));
    const result = await runScript([worker.origin, "--key", pinnedTwo]);
    assert.equal(result.code, 1);
    assert.equal(result.last, "FAIL: key_mismatch");
  });

  test("a price changed in the promises table, past the chain, gives FAIL api_mismatch", async () => {
    const [first] = await worker.query("SELECT id, statement FROM promises ORDER BY id LIMIT 1");
    const changed = { ...JSON.parse(first.statement), price: { amount_minor: 100, currency: "EUR" } };
    await worker.query(`UPDATE promises SET statement = '${JSON.stringify(changed).replaceAll("'", "''")}' WHERE id = ${first.id}`);
    try {
      const result = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(result.code, 1);
      assert.equal(result.last, `FAIL: api_mismatch for ${shop.origin}`);
    } finally {
      await worker.query(`UPDATE promises SET statement = '${first.statement.replaceAll("'", "''")}' WHERE id = ${first.id}`);
    }
  });

  test("an outcome changed in the promises table, past the chain, gives FAIL api_mismatch", async () => {
    const [open] = await worker.query("SELECT id FROM promises WHERE outcome IS NULL ORDER BY id LIMIT 1");
    await worker.query(`UPDATE promises SET outcome = 'kept', outcome_source = 'signed_answer' WHERE id = ${open.id}`);
    try {
      const result = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(result.code, 1);
      assert.equal(result.last, `FAIL: api_mismatch for ${shop.origin}`);
    } finally {
      await worker.query(`UPDATE promises SET outcome = NULL, outcome_source = NULL WHERE id = ${open.id}`);
    }
    assert.equal((await runScript([worker.origin, "--key", keyFile])).code, 0);
  });

  test("a source of an outcome changed in the promises table, past the chain, gives FAIL api_mismatch", async () => {
    const [kept] = await worker.query("SELECT id, outcome_source FROM promises WHERE outcome = 'kept' ORDER BY id LIMIT 1");
    assert.equal(kept.outcome_source, "signed_answer");
    await worker.query(`UPDATE promises SET outcome_source = 'demo' WHERE id = ${kept.id}`);
    try {
      const result = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(result.code, 1, result.stdout);
      assert.equal(result.last, `FAIL: api_mismatch for ${shop.origin}`);
    } finally {
      await worker.query(`UPDATE promises SET outcome_source = 'signed_answer' WHERE id = ${kept.id}`);
    }
    assert.equal((await runScript([worker.origin, "--key", keyFile])).code, 0);
  });

  test("a kept that an operator adds after a signed broken gives FAIL outcome_not_allowed", async () => {
    const [last] = await worker.query("SELECT seq, hash FROM ledger_entries ORDER BY seq DESC LIMIT 1");
    const [broken] = await worker.query("SELECT body FROM ledger_entries WHERE seq = 4");
    const seq = last.seq + 1;
    // The hash is right and the table agrees with the chain, so only the order of the outcomes is wrong.
    const body = { ...JSON.parse(broken.body), seq, outcome: "kept" };
    const [{ id }] = await worker.query("SELECT id FROM promises WHERE outcome = 'broken'");
    assert.equal(body.promise_id, id);
    await worker.query(`INSERT INTO ledger_entries (seq, body, hash, created_at) VALUES (${seq}, '${JSON.stringify(body)}', '${await entryHash(last.hash, body)}', 'x')`);
    await worker.query(`UPDATE promises SET outcome = 'kept' WHERE id = ${id}`);
    try {
      const result = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(result.code, 1, result.stdout);
      assert.equal(result.last, `FAIL: outcome_not_allowed at seq ${seq}`);
    } finally {
      await worker.query(`DELETE FROM ledger_entries WHERE seq = ${seq}`);
      await worker.query(`UPDATE promises SET outcome = 'broken' WHERE id = ${id}`);
    }
    assert.equal((await runScript([worker.origin, "--key", keyFile])).code, 0);
  });

  test("a rewritten chain entry gives FAIL bad_hash at its seq", async () => {
    const [entry] = await worker.query("SELECT seq, body FROM ledger_entries WHERE seq = 4");
    const body = JSON.parse(entry.body);
    await worker.query(`UPDATE ledger_entries SET body = '${JSON.stringify({ ...body, outcome: "kept" }).replaceAll("'", "''")}' WHERE seq = 4`);
    try {
      const result = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(result.code, 1);
      assert.equal(result.last, "FAIL: bad_hash at seq 4");
    } finally {
      await worker.query(`UPDATE ledger_entries SET body = '${entry.body.replaceAll("'", "''")}' WHERE seq = 4`);
    }
  });

  test("a chain that an operator built again from the start fails against a saved checkpoint", async () => {
    const saved = path.join(dir, "before-rewrite.json");
    assert.equal((await runScript([worker.origin, "--key", keyFile, "--save", saved])).code, 0);
    const rows = await worker.query("SELECT seq, body, hash FROM ledger_entries ORDER BY seq");
    const seqs = await worker.query("SELECT id, outcome, outcome_seq FROM promises");
    // The operator changes outcome 4 and computes every hash again: the chain alone is valid.
    await worker.query("UPDATE promises SET outcome = 'kept' WHERE outcome = 'broken'");
    await worker.query("DELETE FROM ledger_entries");
    await worker.query("UPDATE promises SET outcome_seq = NULL");
    try {
      const fresh = await runScript([worker.origin, "--key", keyFile]);
      assert.equal(fresh.code, 0, fresh.stdout);
      const result = await runScript([worker.origin, "--key", keyFile, "--since", saved]);
      assert.equal(result.code, 1);
      assert.equal(result.last, "FAIL: since_mismatch at seq 5");
    } finally {
      await worker.query("DELETE FROM ledger_entries");
      for (const row of rows) {
        await worker.query(`INSERT INTO ledger_entries (seq, body, hash, created_at) VALUES (${row.seq}, '${row.body.replaceAll("'", "''")}', '${row.hash}', 'x')`);
      }
      for (const row of seqs) {
        const outcome = row.outcome === null ? "NULL" : `'${row.outcome}'`;
        await worker.query(`UPDATE promises SET outcome = ${outcome}, outcome_seq = ${row.outcome_seq ?? "NULL"} WHERE id = ${row.id}`);
      }
    }
  });

  test("a missing address or a ledger that does not answer gives FAIL", async () => {
    const result = await runScript(["http://127.0.0.1:9", "--key", keyFile]);
    assert.equal(result.code, 1);
    assert.match(result.last, /^FAIL: unreachable/);
  });
});

describe("scripts/verify-ledger.mjs with a demo item", () => {
  let shop;
  let worker;
  let dir;
  let keyFile;

  before(async () => {
    shop = await startKeyServer();
    const ledgerJwk = await newSigningJwk();
    worker = await startWorker({
      COMPARE_ORIGINS: COMPARE,
      ALLOW_LOCAL_HTTP_SHOPS: "true",
      LEDGER_SIGNING_JWK: JSON.stringify(ledgerJwk),
      DEMO_ITEMS: `${shop.origin}#echo-mini,${shop.origin}#pulse-mini`,
    });
    dir = await mkdtemp(path.join(os.tmpdir(), "verify-ledger-demo-"));
    keyFile = path.join(dir, "ledger-key.json");
    await writeFile(keyFile, JSON.stringify({ keys: [{ kid: "l1", kty: "OKP", crv: "Ed25519", x: ledgerJwk.x }] }));
    const now = Date.now();
    const statement = {
      v: 1, kind: "offer", ref: newRef(), shop: shop.origin, item: { id: "echo-mini", title: "Echo Mini (demo: last unit)" },
      price: { amount_minor: 7900, currency: "EUR" }, city: "Kyiv", delivery_date: "2036-12-22",
      issued_at: new Date(now - MINUTE_MS).toISOString(), expires_at: new Date(now + 29 * MINUTE_MS).toISOString(), alternative: null,
    };
    const envelope = await signStatement(statement, shop.jwk, "k1");
    const response = await fetch(`${worker.origin}/ledger/promises`, { method: "POST", headers: { "content-type": "application/json", Origin: COMPARE }, body: JSON.stringify({ envelope }) });
    assert.equal(response.status, 201);
  });

  after(async () => {
    await worker?.stop();
    await shop?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("a signed demo promise of a listed demo item gives OK", async () => {
    const result = await runScript([worker.origin, "--key", keyFile, "--demo-items", `${shop.origin}#echo-mini`]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.last, /^OK: 1 entries/);
  });

  test("a stock change of a listed demo item gives OK, and of an item outside the list FAIL unlisted_demo", async () => {
    const statement = { v: 1, kind: "demo_stock_change", shop: shop.origin, item_id: "pulse-mini", stock: 5, source: "demo-owner", changed_at: new Date().toISOString() };
    const change = await signStockChange(statement, shop.jwk, "k1");
    const response = await fetch(`${worker.origin}/ledger/stock-changes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ change }) });
    assert.equal(response.status, 201, await response.clone().text());
    const listed = await runScript([worker.origin, "--key", keyFile, "--demo-items", `${shop.origin}#echo-mini,${shop.origin}#pulse-mini`]);
    assert.equal(listed.code, 0, listed.stdout + listed.stderr);
    assert.match(listed.last, /^OK: 2 entries/);
    const unlisted = await runScript([worker.origin, "--key", keyFile, "--demo-items", `${shop.origin}#echo-mini`]);
    assert.equal(unlisted.last, "FAIL: unlisted_demo at seq 2");
  });

  test("a signed promise marked demo for an item outside the list gives FAIL unlisted_demo", async () => {
    // The default list comes from worker/wrangler.toml, which does not name this test shop.
    const result = await runScript([worker.origin, "--key", keyFile]);
    assert.equal(result.code, 1);
    assert.equal(result.last, "FAIL: unlisted_demo at seq 1");
  });
});
