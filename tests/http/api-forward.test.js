// HTTP tests for the API routes of the comparison site.
//
// The comparison site (Cloudflare Pages) forwards /a2a, /mcp, /ledger/promises and
// /v1/chat/completions to the firm-offer-api Worker through the service binding API, so the
// public addresses of the API are on the comparison site's own origin. The Worker runs in
// "wrangler dev" (helpers/wrangler-dev.js) under a unique name, and the site runs in
// "wrangler pages dev", which finds the Worker in the local dev registry by that name.
//
// The tests prove that the forward keeps what the Worker needs: the method, the path, the
// query, the body, the Origin header for CORS, and the CF-Connecting-IP header of the
// visitor for the daily limit of the model proxy.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startCompare } from "./harness.mjs";
import { startFakeUpstream } from "./helpers/fake-upstream.js";
import { freePort, startWorker } from "./helpers/wrangler-dev.js";

const SEED_FILE = new URL("../../worker/seed/demo-outcomes.sql", import.meta.url);
const DEMO_VOLTA = "https://voltaudio-shop.pages.dev";
const SHOP = "http://127.0.0.1:8791";
const OTHER_ORIGIN = "https://agent.example";
const MODEL = "alibaba/qwen3.8-flash";

describe("API routes of the comparison site", () => {
  let upstream;
  let worker;
  let site;

  before(async () => {
    upstream = await startFakeUpstream();
    const port = await freePort();
    const name = `firm-offer-api-test-${process.pid}`;
    worker = await startWorker({
      UPSTREAM_BASE_URL: upstream.baseUrl,
      OTARI_API_KEY: "test-server-key",
      ALLOWED_MODELS: MODEL,
      // One call for each visitor, so the second call of one visitor gets 429.
      DAILY_CALLS_PER_VISITOR: "1",
      SPEND_CAP_USD: "20",
      ALLOWED_ORIGINS: `http://127.0.0.1:${port},${SHOP}`,
      COMPARE_ORIGINS: `http://127.0.0.1:${port}`,
    }, { name });
    await worker.runFile(fileURLToPath(SEED_FILE));
    site = await startCompare({ port, inspectorPort: await freePort(), service: name });
  });

  after(async () => {
    await site?.stop();
    await worker?.stop();
    await upstream?.stop();
  });

  function chat(visitor, origin = SHOP) {
    return fetch(`${site.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": visitor, Origin: origin },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hello" }], stream: true }),
    });
  }

  test("POST /mcp reaches the ledger MCP server", async () => {
    const response = await fetch(`${site.origin}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: OTHER_ORIGIN },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const answer = await response.json();
    assert.deepEqual(answer.result.tools.map((tool) => tool.name), ["get_shop_promises"]);
  });

  test("POST /a2a reaches the A2A endpoint and its answer names the shop's promises", async () => {
    const response = await fetch(`${site.origin}/a2a`, {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "SendMessage",
        params: { message: { role: "ROLE_USER", messageId: "m-1", parts: [{ text: `What did ${DEMO_VOLTA} promise?` }] } },
      }),
    });
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.match(JSON.stringify(answer.result), /voltaudio-shop\.pages\.dev: \d+ signed promises/);
  });

  test("GET /ledger/promises keeps the query and is open to any origin", async () => {
    const direct = await (await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(DEMO_VOLTA)}`)).json();
    const response = await fetch(`${site.origin}/ledger/promises?shop=${encodeURIComponent(DEMO_VOLTA)}`, {
      headers: { Origin: OTHER_ORIGIN },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await response.json(), direct);
  });

  test("the CORS preflight of the model proxy gets the Worker's answer for a shop origin", async () => {
    const response = await fetch(`${site.origin}/v1/chat/completions`, {
      method: "OPTIONS",
      headers: { Origin: SHOP, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    });
    assert.ok(response.status === 204 || response.status === 200, `status ${response.status}`);
    assert.equal(response.headers.get("access-control-allow-origin"), SHOP);
  });

  test("the model proxy streams the reply and counts calls by the visitor's CF-Connecting-IP", async () => {
    const first = await chat("198.51.100.7");
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("access-control-allow-origin"), SHOP);
    assert.match(await first.text(), /data: /);

    // The same visitor is over the limit of 1. A different visitor is not.
    const again = await chat("198.51.100.7");
    assert.equal(again.status, 429);
    await again.text();
    const other = await chat("198.51.100.8");
    assert.equal(other.status, 200);
    await other.text();

    const rows = await worker.query("SELECT calls FROM usage ORDER BY calls");
    assert.deepEqual(rows.map((row) => row.calls), [1, 2]);
  });

  test("a model request over 256 KiB gets the Worker's 413 through the forward", async () => {
    const response = await fetch(`${site.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.9", Origin: SHOP },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "x".repeat(300 * 1024) }], stream: true }),
    });
    assert.equal(response.status, 413);
    assert.match(response.headers.get("content-type"), /^text\/plain/);
    await response.text();
  });

  test("an unknown path under /v1/ or /ledger/ gets the Worker's JSON 404, not the HTML page", async () => {
    for (const pathname of ["/v1/models", "/ledger/other"]) {
      const response = await fetch(`${site.origin}${pathname}`);
      assert.equal(response.status, 404, pathname);
      assert.deepEqual(await response.json(), { error: "not_found" }, pathname);
    }
  });

  test("the static files of the site stay static", async () => {
    const card = await fetch(`${site.origin}/.well-known/agent-card.json`);
    assert.equal(card.status, 200);
    assert.match(card.headers.get("content-type"), /^application\/json/);
    assert.ok((await card.json()).supportedInterfaces);
    const page = await fetch(`${site.origin}/`);
    assert.match(page.headers.get("content-type"), /^text\/html/);
    await page.text();
  });
});
