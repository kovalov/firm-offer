// HTTP tests for the MCP server of the promise ledger (Task 24, step 1).
//
// The Worker runs in "wrangler dev" on a free port (helpers/wrangler-dev.js) with the demo
// records of worker/seed/demo-outcomes.sql. The tests send JSON-RPC requests over HTTP, as an
// MCP client does with the Streamable HTTP transport. One test uses the MCP client of the
// pinned agentic web runtime, so that a client that we did not write also reads the ledger.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { fileURLToPath } from "node:url";
import { McpClient } from "../../vendor/agentic-web/skills/agentify-website/runtime/mcp.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const SEED_FILE = new URL("../../worker/seed/demo-outcomes.sql", import.meta.url);
const DEMO_VOLTA = "https://voltaudio-shop.pages.dev";
const DEMO_NORTHBEAM = "https://northbeam-electronics.pages.dev";
const OTHER_ORIGIN = "https://agent.example";

describe("ledger MCP server", () => {
  let worker;
  let url;
  let nextId = 0;

  before(async () => {
    worker = await startWorker({});
    await worker.runFile(fileURLToPath(SEED_FILE));
    url = `${worker.origin}/mcp`;
  });

  after(async () => {
    await worker?.stop();
  });

  function post(body, headers = {}) {
    return fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  /** Send one JSON-RPC request. Return the HTTP response and the parsed JSON-RPC answer. */
  async function rpc(method, params, headers) {
    const id = ++nextId;
    const response = await post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }, headers);
    const answer = await response.json();
    assert.equal(answer.jsonrpc, "2.0");
    assert.equal(answer.id, id);
    return { response, answer };
  }

  /** Run the request and return the events of its log lines with this word in the name. */
  async function eventsOf(word, send) {
    const mark = worker.log().length;
    await send();
    const events = () =>
      worker.log().slice(mark).split("\n").filter((line) => line.includes('{"event":"')).map((line) => JSON.parse(line.slice(line.indexOf("{"))))
        .filter((entry) => entry.event.includes(word));
    const end = Date.now() + 5_000;
    while (events().length === 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
    return events();
  }

  test("the log names the method and the reason of each call", async () => {
    assert.deepEqual(await eventsOf("mcp_", () => rpc("tools/list")), [
      { event: "mcp_call", method: "tools/list", version: null, status: 200, code: null },
    ]);
    assert.deepEqual(await eventsOf("mcp_", () => rpc("tools/call", { name: "get_shop_promises", arguments: {} })), [
      { event: "mcp_refused", method: "tools/call", version: null, reason: "bad_shop_argument", status: 200, code: null },
    ]);
    assert.deepEqual(await eventsOf("mcp_", () => rpc("resources/list")), [
      { event: "mcp_refused", method: "resources/list", version: null, status: 200, code: -32601 },
    ]);
    // A notification gets 202 without a body: it is not a refusal.
    assert.deepEqual(await eventsOf("mcp_", () => post({ jsonrpc: "2.0", method: "notifications/initialized" })), [
      { event: "mcp_call", method: "notifications/initialized", version: null, status: 202, code: null },
    ]);
  });

  test("initialize returns the requested protocol version, the tools capability and no session id", async () => {
    const { response, answer } = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    assert.equal(response.headers.get("mcp-session-id"), null);
    assert.equal(answer.result.protocolVersion, "2025-06-18");
    assert.deepEqual(answer.result.capabilities, { tools: { listChanged: false } });
    assert.equal(answer.result.serverInfo.name, "firm-offer-ledger");
    assert.equal(typeof answer.result.serverInfo.version, "string");
    assert.equal(typeof answer.result.instructions, "string");
  });

  test("initialize with an unknown protocol version returns the latest version that the server supports", async () => {
    const { answer } = await rpc("initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(answer.result.protocolVersion, "2025-11-25");
  });

  test("each supported protocol version is returned as the client sends it", async () => {
    for (const version of ["2025-06-18", "2025-11-25"]) {
      const { answer } = await rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "test", version: "1" } });
      assert.equal(answer.result.protocolVersion, version);
    }
  });

  test("2025-03-26 is not offered, because this server does not accept the JSON-RPC batches that it requires", async () => {
    const { answer } = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(answer.result.protocolVersion, "2025-11-25");
    const response = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2025-03-26" });
    assert.equal(response.status, 400);
  });

  test("a request with id null returns 400 with an invalid request error, not 202", async () => {
    const response = await post({ jsonrpc: "2.0", id: null, method: "tools/list" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32600);
  });

  test("a notification gets 202 and no body", async () => {
    const response = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(response.status, 202);
    assert.equal(await response.text(), "");
  });

  test("ping returns an empty result", async () => {
    const { answer } = await rpc("ping");
    assert.deepEqual(answer.result, {});
  });

  test("tools/list returns three read-only tools, and get_shop_promises needs a shop", async () => {
    const { response, answer } = await rpc("tools/list", {}, { "mcp-protocol-version": "2025-06-18" });
    assert.equal(response.status, 200);
    assert.deepEqual(answer.result.tools.map((entry) => entry.name), ["get_shop_promises", "verify_offer", "list_shops"]);
    for (const entry of answer.result.tools) assert.equal(entry.annotations.readOnlyHint, true, entry.name);
    const [tool] = answer.result.tools;
    assert.equal(typeof tool.description, "string");
    assert.equal(tool.inputSchema.type, "object");
    assert.deepEqual(tool.inputSchema.required, ["shop"]);
    assert.equal(tool.inputSchema.properties.shop.type, "string");
    assert.equal(tool.outputSchema.type, "object");
  });

  test("the tool tells that an overdue promise is not a broken promise and gives the last watchdog run", async () => {
    const { answer } = await rpc("tools/list", {});
    const [tool] = answer.result.tools;
    assert.match(tool.description, /overdue/);
    assert.match(tool.description, /delivery date passed/);
    assert.match(tool.description, /not a broken promise/);
    assert.match(tool.description, /watchdog\.last_run_at/);
    assert.match(tool.description, /overdue counts the signed promises that the ledger watchdog marked/);
    assert.doesNotMatch(tool.description, /each hour/);
    assert.ok(tool.outputSchema.required.includes("watchdog"));
    assert.deepEqual(tool.outputSchema.properties.watchdog.required, ["last_run_at", "waiting"]);
    assert.match(tool.outputSchema.properties.promises.items.properties.outcome_source.description, /watchdog:/);
  });

  test("tools/call get_shop_promises returns the same record as GET /ledger/promises", async () => {
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop: DEMO_VOLTA } });
    const { result } = answer;
    assert.equal(result.isError, false);
    const read = await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(DEMO_VOLTA)}`);
    const expected = await read.json();
    assert.deepEqual(result.structuredContent, expected);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    assert.deepEqual(JSON.parse(result.content[0].text), expected);
    assert.equal(result.structuredContent.shop, DEMO_VOLTA);
    // The seeded records are demo data: they count apart from the signed promises.
    assert.equal(result.structuredContent.count, 0);
    assert.equal(result.structuredContent.kept, 0);
    assert.equal(result.structuredContent.broken, 0);
    assert.equal(result.structuredContent.overdue, 0);
    assert.deepEqual(result.structuredContent.demo, { count: 5, kept: 4, broken: 1 });
    for (const promise of result.structuredContent.promises) {
      assert.equal(promise.demo, true);
      assert.equal(promise.outcome_source, "demo");
    }
  });

  test("a promise from the MCP tool has no ref, signature or city", async () => {
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop: DEMO_NORTHBEAM } });
    const { promises } = answer.result.structuredContent;
    assert.equal(promises.length, 4);
    for (const promise of promises) {
      for (const field of ["ref", "signature", "city", "statement"]) assert.equal(field in promise, false, field);
    }
    assert.doesNotMatch(answer.result.content[0].text, /DEMN|"ref"|"signature"|"city"/);
  });

  test("a recorded promise without an outcome matches the outputSchema of the tool", async () => {
    const shop = "https://outcome-null.example";
    const statement = {
      v: 1, kind: "offer", ref: "NULLREF1", shop, item: { id: "sx-200", title: "Sonar SX-200" },
      price: { amount_minor: 18900, currency: "EUR" }, delivery_date: "2026-12-20",
      issued_at: "2026-12-18T10:00:00.000Z", expires_at: "2026-12-18T10:30:00.000Z", alternative: null,
    };
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${shop}', 'NULLREF1', '${JSON.stringify(statement)}', 'sig', '2026-12-18T10:01:00.000Z')`,
    );
    const { answer: listed } = await rpc("tools/list", {});
    const validate = new Ajv2020({ strict: false }).compile(listed.result.tools[0].outputSchema);
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop } });
    assert.equal(answer.result.structuredContent.promises[0].outcome, null);
    assert.equal(validate(answer.result.structuredContent), true, JSON.stringify(validate.errors));
    const { answer: demo } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop: DEMO_VOLTA } });
    assert.equal(validate(demo.result.structuredContent), true, JSON.stringify(validate.errors));
  });

  test("get_shop_promises output with an option promise passes the output schema", async () => {
    const shop = "https://option-set.example";
    const statement = {
      v: 1, kind: "offer", ref: "OPTREF22", shop, item: { id: "sx-200", title: "Sonar SX-200" },
      price: { amount_minor: 20900, currency: "EUR" }, delivery_date: "2026-12-20",
      issued_at: "2026-12-18T10:00:00.000Z", expires_at: "2026-12-18T10:30:00.000Z", alternative: null,
      set: "5HJ8KPQA", terms: "express",
    };
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${shop}', 'OPTREF22', '${JSON.stringify(statement)}', 'sig', '2026-12-18T10:01:00.000Z')`,
    );
    const { answer: listed } = await rpc("tools/list", {});
    const validate = new Ajv2020({ strict: false }).compile(listed.result.tools[0].outputSchema);
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop } });
    assert.equal(answer.result.structuredContent.count, 1);
    assert.equal(validate(answer.result.structuredContent), true, JSON.stringify(validate.errors));
  });

  test("a promise that the watchdog marked matches the outputSchema of the tool", async () => {
    const shop = "https://outcome-overdue.example";
    const statement = {
      v: 1, kind: "offer", ref: "OVERDUE1", shop, item: { id: "sx-200", title: "Sonar SX-200" },
      price: { amount_minor: 18900, currency: "EUR" }, delivery_date: "2026-12-10",
      issued_at: "2026-12-08T10:00:00.000Z", expires_at: "2026-12-08T10:30:00.000Z", alternative: null,
    };
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at, outcome, outcome_source) VALUES ('${shop}', 'OVERDUE1', '${JSON.stringify(statement)}', 'sig', '2026-12-08T10:01:00.000Z', 'overdue_unknown', 'watchdog')`,
    );
    await worker.query("INSERT OR REPLACE INTO watchdog_runs (id, last_run_at, last_marked) VALUES (1, '2026-12-11T12:17:00.000Z', 1)");
    const { answer: listed } = await rpc("tools/list", {});
    const validate = new Ajv2020({ strict: false }).compile(listed.result.tools[0].outputSchema);
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop } });
    const content = answer.result.structuredContent;
    assert.equal(content.overdue, 1);
    assert.deepEqual(content.watchdog, { last_run_at: "2026-12-11T12:17:00.000Z", waiting: 0 });
    assert.equal(content.promises[0].outcome_source, "watchdog");
    assert.equal(validate(content), true, JSON.stringify(validate.errors));
  });

  test("a shop with no records gets count 0", async () => {
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop: "https://cornergadget-shop.pages.dev" } });
    assert.equal(answer.result.isError, false);
    assert.equal(answer.result.structuredContent.count, 0);
    assert.deepEqual(answer.result.structuredContent.promises, []);
  });

  test("a shop that is not a bare origin gives a tool error, not a protocol error", async () => {
    for (const shop of ["voltaudio-shop.pages.dev", `${DEMO_VOLTA}/path`, "", 42]) {
      const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: { shop } });
      assert.equal(answer.error, undefined, String(shop));
      assert.equal(answer.result.isError, true, String(shop));
      assert.match(answer.result.content[0].text, /origin/);
    }
    const { answer } = await rpc("tools/call", { name: "get_shop_promises", arguments: {} });
    assert.equal(answer.result.isError, true);
  });

  test("tools/call with an unknown tool or without a name returns error -32602", async () => {
    for (const params of [{ name: "delete_everything", arguments: {} }, { arguments: {} }]) {
      const { answer } = await rpc("tools/call", params);
      assert.equal(answer.error.code, -32602, JSON.stringify(params));
      assert.equal(answer.result, undefined);
    }
  });

  test("an unknown method returns error -32601", async () => {
    const { answer } = await rpc("resources/list", {});
    assert.equal(answer.error.code, -32601);
  });

  test("a body that is not JSON returns 400 with a parse error", async () => {
    const response = await post("{not json");
    assert.equal(response.status, 400);
    const answer = await response.json();
    assert.equal(answer.error.code, -32700);
    assert.equal(answer.id, null);
  });

  test("a batch or a message without the JSON-RPC 2.0 shape returns 400 with an invalid request error", async () => {
    for (const body of ["[]", JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]), JSON.stringify({ id: 1, method: "ping" }), "42"]) {
      const response = await post(body);
      assert.equal(response.status, 400, body);
      assert.equal((await response.json()).error.code, -32600, body);
    }
  });

  test("an unsupported MCP-Protocol-Version header returns 400", async () => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "1999-01-01" });
    assert.equal(response.status, 400);
  });

  test("POST without a JSON content type returns 415", async () => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "content-type": "text/plain" });
    assert.equal(response.status, 415);
  });

  test("POST with a body over 8192 bytes returns 413", async () => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(9000) } });
    assert.equal(response.status, 413);
  });

  test("GET and DELETE return 405, because the server opens no event stream and keeps no session", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(url, { method, headers: { accept: "text/event-stream" } });
      assert.equal(response.status, 405, method);
      assert.match(response.headers.get("allow"), /POST/);
    }
  });

  test("any origin gets CORS * on POST", async () => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: OTHER_ORIGIN });
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
  });

  test("a preflight from any origin allows POST and the MCP headers", async () => {
    const response = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: OTHER_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type, mcp-protocol-version, mcp-session-id",
      },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("access-control-allow-methods"), /POST/);
    const allowed = response.headers.get("access-control-allow-headers").toLowerCase().split(/\s*,\s*/);
    for (const header of ["content-type", "mcp-protocol-version", "mcp-session-id"]) assert.ok(allowed.includes(header), header);
  });

  test("the MCP client of the agentic web runtime lists and calls the tool", async () => {
    const client = new McpClient({ url });
    const tools = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ["get_shop_promises", "verify_offer", "list_shops"]);
    const text = await client.callTool("get_shop_promises", { shop: DEMO_VOLTA });
    const record = JSON.parse(text);
    assert.equal(record.count, 0);
    assert.deepEqual(record.demo, { count: 5, kept: 4, broken: 1 });
    const error = await client.callTool("get_shop_promises", { shop: "not an origin" });
    assert.match(error, /^MCP tool error: /);
  });
});
