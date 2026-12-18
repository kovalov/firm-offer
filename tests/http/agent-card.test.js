// HTTP tests for the Agent Card route of the firm-offer-api Worker, without the ledger key.
//
// tests/http/api-forward.test.js checks the signed card through the comparison site. This
// file checks what the Worker does when the secret LEDGER_SIGNING_JWK is not set, and the
// methods that the route refuses.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { buildAgentCard, handleAgentCard } from "../../worker/src/agent-card.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const PUBLIC_ORIGIN = "https://compare.example";

describe("Agent Card route of the Worker", () => {
  let worker;

  before(async () => {
    // An empty LEDGER_SIGNING_JWK wins over a key in worker/.dev.vars on the developer's machine.
    worker = await startWorker({ PUBLIC_ORIGIN, LEDGER_SIGNING_JWK: "" });
  });

  after(async () => {
    await worker?.stop();
  });

  test("without the ledger key the card is served without signatures", async () => {
    const response = await fetch(`${worker.origin}/.well-known/agent-card.json`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const card = await response.json();
    assert.equal(card.signatures, undefined);
    assert.equal(card.supportedInterfaces[0].url, `${PUBLIC_ORIGIN}/a2a`);
    assert.equal(card.provider.url, PUBLIC_ORIGIN);
  });

  test("HEAD gets the headers and OPTIONS gets CORS", async () => {
    const head = await fetch(`${worker.origin}/.well-known/agent-card.json`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.match(head.headers.get("content-type"), /^application\/json/);
    const options = await fetch(`${worker.origin}/.well-known/agent-card.json`, { method: "OPTIONS" });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("access-control-allow-origin"), "*");
    assert.equal(options.headers.get("access-control-allow-headers"), "*");
  });

  test("POST and DELETE get 405", async () => {
    for (const method of ["POST", "DELETE"]) {
      const response = await fetch(`${worker.origin}/.well-known/agent-card.json`, { method });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS", method);
      await response.body?.cancel();
    }
  });
});

describe("handleAgentCard with a bad ledger key", () => {
  test("a secret that is not a usable Ed25519 JWK gives the card without signatures, not 500", async () => {
    const bad = ["not json", "{}", JSON.stringify({ kty: "OKP", crv: "Ed25519", x: "AAAA", d: "AAAA" })];
    for (const secret of bad) {
      const response = await handleAgentCard(new Request(`${PUBLIC_ORIGIN}/.well-known/agent-card.json`), {
        PUBLIC_ORIGIN,
        LEDGER_SIGNING_JWK: secret,
      });
      assert.equal(response.status, 200, secret);
      const card = await response.json();
      assert.equal(card.signatures, undefined, secret);
      assert.equal(card.supportedInterfaces[0].url, `${PUBLIC_ORIGIN}/a2a`, secret);
    }
  });
});

describe("handleAgentCard with a bad public origin", () => {
  test("an empty or bad PUBLIC_ORIGIN gives a JSON 500, not an uncaught error", async () => {
    for (const origin of [undefined, "", "https://compare.example/x"]) {
      const response = await handleAgentCard(new Request("https://compare.example/.well-known/agent-card.json"), {
        PUBLIC_ORIGIN: origin,
      });
      assert.equal(response.status, 500, String(origin));
      assert.deepEqual(await response.json(), { error: "agent_card_unavailable" }, String(origin));
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
    }
  });
});

describe("buildAgentCard", () => {
  test("puts the public origin in place of each origin token", () => {
    const card = buildAgentCard("https://compare.example");
    assert.doesNotMatch(JSON.stringify(card), /\{\{/);
    assert.equal(card.documentationUrl, "https://compare.example/");
  });

  test("refuses an empty origin, an origin with a path and a value that is not a URL", () => {
    for (const origin of [undefined, "", "https://compare.example/x", "compare.example"]) {
      assert.throws(() => buildAgentCard(origin), /PUBLIC_ORIGIN/, String(origin));
    }
  });

  test("refuses a template token that is not compare or api", () => {
    assert.throws(() => buildAgentCard("https://compare.example", '{"url":"{{origin:volta}}"}'), /volta/);
  });
});
