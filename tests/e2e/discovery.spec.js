// End-to-end tests on the discovery files of the comparison site (Task 24).
// Run "npm run build -- --env test" and "npm run dev -- --env test" first.
//
// Cloudflare Pages answers 200 with the HTML page for a path that has no file. So each
// test checks the content type and the JSON, not only the status.

import { test, expect } from "@playwright/test";
import { verifyAgentCard } from "../../shared/agent-card-signature.js";

const COMPARE = "http://localhost:8788";
const API = "http://localhost:8788";

async function getJson(request, url) {
  const response = await request.get(url);
  expect(response.status(), url).toBe(200);
  expect(response.headers()["content-type"], url).toMatch(/^application\/json/);
  expect(response.headers()["access-control-allow-origin"], url).toBe("*");
  return response.json();
}

test("agent-mcp.json and its .well-known copy point to the ledger MCP server", async ({ request }) => {
  const descriptor = await getJson(request, `${COMPARE}/agent-mcp.json`);
  expect(descriptor).toMatchObject({
    protocol: "firm-offer-agent-mcp/v1",
    network: "firm_offer_desk",
    front_man: "firm_offer_assistant",
    available: false,
    ledger_mcp: { url: `${API}/mcp`, transport: "streamable-http", tools: ["get_shop_promises", "verify_offer", "list_shops"] },
  });
  expect(await getJson(request, `${COMPARE}/.well-known/firm-offer-agent.json`)).toEqual(descriptor);
});

test("the MCP server that agent-mcp.json names lists the same tools", async ({ request }) => {
  const { ledger_mcp: ledger } = await getJson(request, `${COMPARE}/agent-mcp.json`);
  const response = await request.post(ledger.url, {
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: COMPARE },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  expect(response.status()).toBe(200);
  const { result } = await response.json();
  expect(result.tools.map((tool) => tool.name)).toEqual(ledger.tools);
});

test("the A2A Agent Card is JSON, and its JSON-RPC interface answers SendMessage", async ({ request }) => {
  const card = await getJson(request, `${COMPARE}/.well-known/agent-card.json`);
  expect(card.name).toBe("Firm Offer ledger agent");
  const [preferred] = card.supportedInterfaces;
  expect(preferred).toEqual({ url: `${API}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" });
  const response = await request.post(preferred.url, {
    headers: { "content-type": "application/json", "a2a-version": preferred.protocolVersion, origin: COMPARE },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: { message: { role: "ROLE_USER", messageId: "e2e-1", parts: [{ text: "http://127.0.0.1:8791" }] } },
    },
  });
  expect(response.status()).toBe(200);
  const { result } = await response.json();
  expect(result.message.role).toBe("ROLE_AGENT");
  const data = result.message.parts.find((part) => "data" in part);
  expect(data.data.shop).toBe("http://127.0.0.1:8791");
  expect(data.data.demo).toEqual({ count: expect.any(Number), kept: expect.any(Number), broken: expect.any(Number) });
});

test("the A2A Agent Card is signed by the ledger key that /ledger/key publishes", async ({ request }) => {
  const card = await getJson(request, `${COMPARE}/.well-known/agent-card.json`);
  expect(card.signatures).toHaveLength(1);
  const header = JSON.parse(Buffer.from(card.signatures[0].protected, "base64url").toString("utf8"));
  expect(header).toEqual({ alg: "EdDSA", typ: "JOSE", kid: "l1", jku: `${API}/ledger/key` });
  const jwks = await getJson(request, header.jku);
  expect(await verifyAgentCard(card, jwks)).toEqual({ ok: true, kid: "l1" });
});
