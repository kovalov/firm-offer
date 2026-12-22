// Unit tests for scripts/ledger-witness.mjs with a fake check. The test with the real check
// and a real Worker is tests/http/ledger-witness.test.js.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { witness } from "../../scripts/ledger-witness.mjs";

const HEAD = "a".repeat(64);

describe("ledger witness", () => {
  let folder;
  let calls;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "witness-test-"));
    calls = [];
  });

  afterEach(() => rm(folder, { recursive: true, force: true }));

  // A check that gives these results in order. A number is a ledger of that size that passes.
  function fakeVerify(...results) {
    return async (args) => {
      calls.push(args);
      const result = results[calls.length - 1];
      if (typeof result === "string") return { ok: false, output: result, last: result };
      const statement = { size: result, head: HEAD, issued_at: "2026-12-22T10:00:00.000Z" };
      await writeFile(args[args.indexOf("--save") + 1], JSON.stringify({ statement }));
      return { ok: true, output: "OK", last: "OK" };
    };
  }

  const run = (verify, args = []) => witness(folder, args, { verify, retryMs: 0, print: () => {} });

  test("the first run saves a checkpoint and uses no --since", async () => {
    const result = await run(fakeVerify(7), ["https://ledger.example"]);
    assert.deepEqual(result, { code: 0, saved: path.join(folder, "000000000007.json") });
    assert.equal(calls[0][0], "https://ledger.example");
    assert.equal(calls[0].includes("--since"), false);
  });

  test("a run compares with the largest size and ignores other files", async () => {
    for (const name of ["000000000009.json", "000000000010.json", "notes.json"]) await writeFile(path.join(folder, name), "{}");
    assert.equal((await run(fakeVerify(12))).code, 0);
    assert.equal(calls[0][calls[0].indexOf("--since") + 1], path.join(folder, "000000000010.json"));
  });

  test("a ledger without new entries saves nothing and keeps the file", async () => {
    await writeFile(path.join(folder, "000000000007.json"), "first");
    assert.deepEqual(await run(fakeVerify(7)), { code: 0, saved: null });
    assert.equal(await readFile(path.join(folder, "000000000007.json"), "utf8"), "first");
  });

  test("a failed check gives code 1 at once and saves nothing", async () => {
    assert.deepEqual(await run(fakeVerify("FAIL: since_mismatch at seq 7", 8)), { code: 1, saved: null });
    assert.equal(calls.length, 1);
    assert.deepEqual(await readdir(folder), []);
  });

  test("a site that answers on the second attempt gives a checkpoint", async () => {
    assert.equal((await run(fakeVerify("FAIL: status 503 from /ledger/key", 8))).code, 0);
    assert.equal(calls.length, 2);
  });

  test("a site that does not answer gives code 2 after three attempts", async () => {
    const reason = "FAIL: unreachable: https://ledger.example/ledger/key (ECONNREFUSED)";
    assert.deepEqual(await run(fakeVerify(reason, reason, reason, 8)), { code: 2, saved: null });
    assert.equal(calls.length, 3);
    assert.deepEqual(await readdir(folder), []);
  });

  test("the caller cannot set --since or --save", async () => {
    await assert.rejects(run(fakeVerify(7), ["--since", "x"]));
    await assert.rejects(run(fakeVerify(7), ["--save", "x"]));
  });
});
