// scripts/verify-agent-card.mjs: check the signature of a published Agent Card in one command.
//
// The test runs the script as a person runs it, against a local HTTP server that serves a
// card and the JWK Set of the ledger.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { signAgentCard } from "../../shared/agent-card-signature.js";
import { buildAgentCard, LEDGER_KID } from "../../worker/src/agent-card.js";

const SCRIPT = fileURLToPath(new URL("../../scripts/verify-agent-card.mjs", import.meta.url));

const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const PRIVATE = await crypto.subtle.exportKey("jwk", pair.privateKey);
const PUBLIC = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: LEDGER_KID };

function runScript(url) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, url], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("exit", (code) => resolve({ code, output: output.trim() }));
  });
}

describe("verify-agent-card.mjs", () => {
  let server;
  let origin;
  const files = new Map();

  before(async () => {
    server = http.createServer((request, response) => {
      if (request.url === "/redirect-key") {
        // The same server under another origin (localhost, not 127.0.0.1) has the right key.
        response.writeHead(302, { location: `http://localhost:${server.address().port}/ledger/key` });
        response.end();
        return;
      }
      const body = files.get(request.url);
      response.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      response.end(body ?? "{}");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    const card = buildAgentCard(origin);
    const jku = `${origin}/ledger/key`;
    const signed = await signAgentCard(card, PRIVATE, { kid: LEDGER_KID, jku });
    files.set("/ledger/key", JSON.stringify({ keys: [PUBLIC] }));
    files.set("/good.json", JSON.stringify(signed));
    files.set("/changed.json", JSON.stringify({ ...signed, description: `${signed.description} Changed.` }));
    files.set("/unsigned.json", JSON.stringify(card));
    const foreign = await signAgentCard(card, PRIVATE, { kid: LEDGER_KID, jku: "https://keys.example/ledger/key" });
    files.set("/foreign.json", JSON.stringify(foreign));
    const nokey = await signAgentCard(card, PRIVATE, { kid: LEDGER_KID, jku: `${origin}/no-key` });
    files.set("/nokey.json", JSON.stringify(nokey));
    const redirected = await signAgentCard(card, PRIVATE, { kid: LEDGER_KID, jku: `${origin}/redirect-key` });
    files.set("/redirected.json", JSON.stringify(redirected));
    files.set("/badheader.json", JSON.stringify({ ...card, signatures: [{ protected: "bm90IGpzb24", signature: "AA" }] }));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("a good card gives OK and exit code 0", async () => {
    const { code, output } = await runScript(`${origin}/good.json`);
    assert.equal(code, 0, output);
    assert.equal(output.split("\n").at(-1), `OK kid=${LEDGER_KID} jku=${origin}/ledger/key`);
  });

  test("a changed card gives FAIL bad_signature and exit code 1", async () => {
    const { code, output } = await runScript(`${origin}/changed.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL bad_signature");
  });

  test("a card without signatures gives FAIL no_signature", async () => {
    const { code, output } = await runScript(`${origin}/unsigned.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL no_signature");
  });

  test("a key address on another origin gives FAIL foreign_jku", async () => {
    const { code, output } = await runScript(`${origin}/foreign.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL foreign_jku");
  });

  test("a card URL over plain http on a host that is not local gives FAIL insecure_url", async () => {
    const { code, output } = await runScript("http://compare.example/.well-known/agent-card.json");
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL insecure_url");
  });

  test("a key address that does not answer gives FAIL key_unavailable", async () => {
    const { code, output } = await runScript(`${origin}/nokey.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL key_unavailable");
  });

  test("a key address that redirects to another origin gives FAIL key_unavailable", async () => {
    const { code, output } = await runScript(`${origin}/redirected.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL key_unavailable");
  });

  test("a protected header that is not JSON gives FAIL bad_header", async () => {
    const { code, output } = await runScript(`${origin}/badheader.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL bad_header");
  });

  test("a card that does not answer gives FAIL card_unavailable", async () => {
    const { code, output } = await runScript(`${origin}/missing.json`);
    assert.equal(code, 1);
    assert.equal(output.split("\n").at(-1), "FAIL card_unavailable");
  });
});
