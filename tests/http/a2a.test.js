// HTTP tests for the A2A endpoint of the promise ledger (Task 24, step 2).
//
// The Worker runs in "wrangler dev" on a free port with the demo records of
// worker/seed/demo-outcomes.sql. The tests send A2A 1.0 requests in the JSON-RPC binding,
// as the Agent Card of the comparison site declares.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatorFor } from "../a2a-schema.js";
import { startWorker } from "./helpers/wrangler-dev.js";

const SEED_FILE = new URL("../../worker/seed/demo-outcomes.sql", import.meta.url);
const DEMO_VOLTA = "https://voltaudio-shop.pages.dev";
const DEMO_NORTHBEAM = "https://northbeam-electronics.pages.dev";
const OTHER_ORIGIN = "https://agent.example";
const validateResponse = validatorFor("Send Message Response");

describe("ledger A2A endpoint", () => {
  let worker;
  let url;
  let nextId = 0;

  before(async () => {
    worker = await startWorker({});
    await worker.runFile(fileURLToPath(SEED_FILE));
    url = `${worker.origin}/a2a`;
  });

  after(async () => {
    await worker?.stop();
  });

  function post(body, headers = {}) {
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function rpc(method, params, headers) {
    const id = ++nextId;
    const response = await post({ jsonrpc: "2.0", id, method, params }, headers);
    const answer = await response.json();
    assert.equal(answer.jsonrpc, "2.0");
    assert.equal(answer.id, id);
    return { response, answer };
  }

  function userMessage(parts, extra = {}) {
    return { message: { role: "ROLE_USER", messageId: `m-${nextId}`, parts, ...extra } };
  }

  async function ledger(shop) {
    return (await fetch(`${worker.origin}/ledger/promises?shop=${encodeURIComponent(shop)}`)).json();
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

  test("the log names the method and the reason of each call, and no text of the caller", async () => {
    const mark = worker.log().length;
    assert.deepEqual(await eventsOf("a2a_", () => rpc("SendMessage", userMessage([{ text: DEMO_VOLTA }]))), [
      { event: "a2a_call", method: "SendMessage", version: "1.0", status: 200, code: null },
    ]);
    assert.deepEqual(await eventsOf("a2a_", () => rpc("SendMessage", userMessage([{ text: "my private words" }]))), [
      { event: "a2a_call", method: "SendMessage", version: "1.0", note: "no_shop_in_message", status: 200, code: null },
    ]);
    assert.deepEqual(await eventsOf("a2a_", () => rpc("message/send", {}, { "a2a-version": "" })), [
      { event: "a2a_refused", method: "message/send", version: null, status: 200, code: -32009 },
    ]);
    assert.deepEqual(await eventsOf("a2a_", () => rpc("my private words", {})), [
      { event: "a2a_refused", method: "other", version: "1.0", status: 200, code: -32601 },
    ]);
    assert.deepEqual(await eventsOf("a2a_", () => post("not json")), [
      { event: "a2a_refused", method: null, version: null, status: 400, code: -32700 },
    ]);
    assert.equal(worker.log().slice(mark).includes("private words"), false);
  });

  test("SendMessage with a shop origin in text returns an agent message with the ledger record", async () => {
    const { response, answer } = await rpc("SendMessage", userMessage([{ text: `What did ${DEMO_VOLTA} promise?` }], { contextId: "ctx-1" }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    const { message } = answer.result;
    assert.equal(validateResponse(answer.result), true, JSON.stringify(validateResponse.errors));
    assert.equal(answer.result.task, undefined);
    assert.equal(message.role, "ROLE_AGENT");
    assert.equal(typeof message.messageId, "string");
    assert.notEqual(message.messageId, "");
    assert.equal(message.contextId, "ctx-1");
    const text = message.parts.find((part) => "text" in part);
    const data = message.parts.find((part) => "data" in part);
    assert.equal(
      text.text,
      `${DEMO_VOLTA}: 0 signed promises in the Firm Offer ledger, demo data apart: 0 kept and 0 broken by the shop's signed answer to a reservation. ` +
        "Demo data (promises for a demo item, and records that the operator added): 5 promises, 4 kept, 1 broken.",
    );
    assert.equal(data.mediaType, "application/json");
    assert.deepEqual(data.data, await ledger(DEMO_VOLTA));
  });

  test("SendMessage takes the shop from a data part and uses only the origin of a URL", async () => {
    const { answer } = await rpc("SendMessage", userMessage([{ data: { shop: `${DEMO_NORTHBEAM}/catalog?x=1` } }]));
    const data = answer.result.message.parts.find((part) => "data" in part);
    assert.deepEqual(data.data, await ledger(DEMO_NORTHBEAM));
    for (const promise of data.data.promises) {
      for (const field of ["ref", "signature", "city"]) assert.equal(field in promise, false, field);
    }
    assert.equal(answer.result.message.contextId, undefined);
  });

  test("SendMessage without a shop origin returns a guide, and its example message works", async () => {
    const { answer } = await rpc("SendMessage", userMessage([{ text: "Which shop keeps its promises?" }]));
    const { message } = answer.result;
    assert.equal(message.role, "ROLE_AGENT");
    assert.equal(message.parts.length, 2);
    assert.match(message.parts[0].text, /shop origin/);
    assert.equal(validateResponse(answer.result), true, JSON.stringify(validateResponse.errors));
    const second = await rpc("SendMessage", { message: message.parts[1].data.example_message });
    assert.equal(second.answer.result.message.parts[1].data.shop, "https://voltaudio-shop.pages.dev");
  });

  test("SendMessage without a valid user message returns error -32602", async () => {
    const bad = [
      {},
      { message: { role: "ROLE_USER", messageId: "m", parts: [] } },
      { message: { role: "ROLE_AGENT", messageId: "m", parts: [{ text: DEMO_VOLTA }] } },
      { message: { role: "ROLE_USER", parts: [{ text: DEMO_VOLTA }] } },
    ];
    for (const params of bad) {
      const { answer } = await rpc("SendMessage", params);
      assert.equal(answer.error.code, -32602, JSON.stringify(params));
    }
  });

  test("a request without A2A-Version means version 0.3 and gets VersionNotSupportedError -32009", async () => {
    const id = ++nextId;
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "SendMessage", params: userMessage([{ text: DEMO_VOLTA }]) }),
    });
    const answer = await response.json();
    assert.equal(answer.error.code, -32009);
    assert.equal(answer.id, id);
  });

  test("A2A-Version 1.0 in the query string is accepted, and 0.5 is refused", async () => {
    const request = (query, headers) =>
      fetch(`${url}${query}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: userMessage([{ text: DEMO_VOLTA }]) }),
      });
    assert.equal((await (await request("?A2A-Version=1.0")).json()).result.message.role, "ROLE_AGENT");
    assert.equal((await (await request("", { "a2a-version": "0.5" })).json()).error.code, -32009);
  });

  test("the task methods answer as for an agent that keeps no tasks", async () => {
    assert.equal((await rpc("GetTask", { id: "t-1" })).answer.error.code, -32001);
    assert.equal((await rpc("CancelTask", { id: "t-1" })).answer.error.code, -32001);
    assert.deepEqual((await rpc("ListTasks", {})).answer.result.tasks, []);
  });

  test("the capabilities that the card declares false return UnsupportedOperationError -32004 (A2A 1.0, 3.3.4)", async () => {
    assert.equal((await rpc("SendStreamingMessage", userMessage([{ text: DEMO_VOLTA }]))).answer.error.code, -32004);
    assert.equal((await rpc("SubscribeToTask", { id: "t-1" })).answer.error.code, -32004);
    assert.equal((await rpc("GetExtendedAgentCard", {})).answer.error.code, -32004);
  });

  test("push notification methods return PushNotificationNotSupportedError -32003", async () => {
    assert.equal((await rpc("CreateTaskPushNotificationConfig", {})).answer.error.code, -32003);
  });

  test("punctuation right after the URL in a sentence is not part of the shop origin", async () => {
    const expected = await ledger(DEMO_VOLTA);
    for (const text of [`Check ${DEMO_VOLTA}.`, `Is ${DEMO_VOLTA}, reliable?`, `${DEMO_VOLTA}!`, `(${DEMO_VOLTA})`, `"${DEMO_VOLTA}"`]) {
      const { answer } = await rpc("SendMessage", userMessage([{ text }]));
      const data = answer.result.message.parts.find((part) => "data" in part);
      assert.deepEqual(data?.data, expected, text);
    }
  });

  test("an unknown method returns -32601, and a body that is not JSON returns -32700", async () => {
    assert.equal((await rpc("message/send", {})).answer.error.code, -32601);
    const response = await post("{not json");
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32700);
  });

  test("a batch or a message without the JSON-RPC 2.0 shape returns -32600", async () => {
    for (const body of ["[]", JSON.stringify({ id: 1, method: "SendMessage" }), JSON.stringify({ jsonrpc: "2.0", method: "SendMessage" })]) {
      const response = await post(body);
      assert.equal(response.status, 400, body);
      assert.equal((await response.json()).error.code, -32600, body);
    }
  });

  test("POST without a JSON content type returns 415, a body over 8192 bytes returns 413, GET returns 405", async () => {
    assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ListTasks" }, { "content-type": "text/plain" })).status, 415);
    assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { pad: "x".repeat(9000) } })).status, 413);
    const response = await fetch(url);
    assert.equal(response.status, 405);
    assert.match(response.headers.get("allow"), /POST/);
  });

  test("any origin gets CORS *, and a preflight allows the A2A headers", async () => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "ListTasks", params: {} }, { origin: OTHER_ORIGIN });
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: { origin: OTHER_ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type, a2a-version, a2a-extensions" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    const allowed = preflight.headers.get("access-control-allow-headers").toLowerCase().split(/\s*,\s*/);
    for (const header of ["content-type", "a2a-version", "a2a-extensions"]) assert.ok(allowed.includes(header), header);
  });

  // This test writes a watchdog run, so it is the last one: the texts above have no run.
  test("the summary names overdue promises without an outcome and the time of the last watchdog run", async () => {
    const shop = "https://overdue-shop.example";
    const statement = {
      v: 1, kind: "offer", ref: "OVERDUE2", shop, item: { id: "sx-200", title: "Sonar SX-200" },
      price: { amount_minor: 18900, currency: "EUR" }, delivery_date: "2026-12-10",
      issued_at: "2026-12-08T10:00:00.000Z", expires_at: "2026-12-08T10:30:00.000Z", alternative: null,
    };
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at, outcome, outcome_source) VALUES ('${shop}', 'OVERDUE2', '${JSON.stringify(statement)}', 'sig', '2026-12-08T10:01:00.000Z', 'overdue_unknown', 'watchdog')`,
    );
    await worker.query(
      `INSERT INTO promises (shop, ref, statement, signature, recorded_at) VALUES ('${shop}', 'OVERDUE3', '${JSON.stringify({ ...statement, ref: "OVERDUE3" })}', 'sig', '2026-12-08T10:01:00.000Z')`,
    );
    await worker.query("INSERT OR REPLACE INTO watchdog_runs (id, last_run_at, last_marked) VALUES (1, '2026-12-11T12:17:00.000Z', 1)");
    const { answer } = await rpc("SendMessage", userMessage([{ text: `Is ${shop} reliable?` }]));
    const text = answer.result.message.parts.find((part) => "text" in part);
    assert.equal(
      text.text,
      `${shop}: 2 signed promises in the Firm Offer ledger, demo data apart: 0 kept and 0 broken by the shop's signed answer to a reservation. ` +
        "1 overdue: the delivery date passed and nobody reported the outcome. This is not a broken promise. " +
        "1 more passed the delivery date without a reported outcome, and wait for the overdue mark. " +
        "Demo data (promises for a demo item, and records that the operator added): 0 promises, 0 kept, 0 broken. " +
        "The watchdog last checked the ledger at 2026-12-11T12:17:00.000Z.",
    );
  });
});
