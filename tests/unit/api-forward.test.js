// Unit tests for sites/compare/api-forward.js: the forward of the API routes of the
// comparison site to the firm-offer-api Worker.
//
// The runtime keeps the visitor's own model key in a cookie on the comparison site's origin
// (vendor/.../runtime/byok.js, Path=/). The API routes are on the same origin, so the
// browser sends that cookie with each API request. The forward must not give it to the Worker.

import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest } from "../../sites/compare/api-forward.js";

function captureApi() {
  const seen = [];
  return {
    seen,
    API: {
      async fetch(request) {
        seen.push({ method: request.method, url: request.url, headers: new Headers(request.headers), body: await request.text() });
        return new Response("ok", { status: 201, headers: { "x-from": "worker" } });
      },
    },
  };
}

test("the forward keeps the method, URL, body, Origin and CF-Connecting-IP and returns the Worker's response", async () => {
  const { seen, API } = captureApi();
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const request = new Request("https://firm-offer.pages.dev/ledger/promises?shop=https%3A%2F%2Fvoltaudio-shop.pages.dev", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://voltaudio-shop.pages.dev", "cf-connecting-ip": "203.0.113.9" },
    body,
  });
  const response = await onRequest({ request, env: { API } });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-from"), "worker");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].url, request.url);
  assert.equal(seen[0].body, body);
  assert.equal(seen[0].headers.get("origin"), "https://voltaudio-shop.pages.dev");
  assert.equal(seen[0].headers.get("cf-connecting-ip"), "203.0.113.9");
  assert.equal(seen[0].headers.get("content-type"), "application/json");
});

test("the forward does not give the visitor's cookies to the Worker", async () => {
  const { seen, API } = captureApi();
  const request = new Request("https://firm-offer.pages.dev/v1/chat/completions", {
    method: "OPTIONS",
    headers: { cookie: "nsweb_byok=%7B%22key%22%3A%22secret%22%7D; other=1", origin: "https://firm-offer.pages.dev" },
  });
  await onRequest({ request, env: { API } });
  assert.equal(seen[0].headers.get("cookie"), null);
  assert.equal(seen[0].headers.get("origin"), "https://firm-offer.pages.dev");
});
