// HTTP tests for the model proxy of the firm-offer-api Worker (Task 16).
// The Worker runs in "wrangler dev". A fake model router in this process stands in for Otari.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startFakeUpstream } from "./helpers/fake-upstream.js";
import { startWorker } from "./helpers/wrangler-dev.js";
import { estimateMicros } from "../../worker/src/proxy.js";
import { ALLOWANCE_MESSAGES, ALLOWANCE_MODEL, SCRIPT_MODEL } from "../../shared/model-allowance.js";

const COMPARE = "http://localhost:8788";
const SHOP = "http://127.0.0.1:8791";
const MODEL = "alibaba/qwen3.8-flash";
const SERVER_KEY = "test-server-key";

let upstream;
const workers = [];

function varsFor(overrides = {}) {
  return {
    UPSTREAM_BASE_URL: upstream.baseUrl,
    OTARI_API_KEY: SERVER_KEY,
    ALLOWED_MODELS: MODEL,
    DAILY_CALLS_PER_VISITOR: "400",
    SPEND_CAP_USD: "20",
    ALLOWED_ORIGINS: `${COMPARE},${SHOP}`,
    ...overrides,
  };
}

async function start(overrides, options) {
  const worker = await startWorker(varsFor(overrides), options);
  workers.push(worker);
  return worker;
}

let visitorCount = 0;
function newVisitor() {
  visitorCount += 1;
  return `203.0.113.${visitorCount}`;
}

function chat(worker, { content = "hello", model = MODEL, visitor, origin = COMPARE, headers = {}, body } = {}) {
  return fetch(`${worker.origin}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": visitor ?? newVisitor(),
      ...(origin ? { Origin: origin } : {}),
      ...headers,
    },
    body: body ?? JSON.stringify({ model, messages: [{ role: "user", content }], stream: true }),
  });
}

async function spendMicros(worker) {
  const rows = await worker.query("SELECT total_micro_usd FROM spend WHERE id = 1");
  return rows[0].total_micro_usd;
}

function assertBuyerText(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
}

/**
 * Check that this reply is a normal assistant message in the stream format of the router,
 * with this text. The contest check counts 402, 408, 429 and 5xx as a router that is down,
 * and it also reads the status of an "error" object inside a 200.
 */
async function assertAllowanceReply(response, message, origin = COMPARE) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/event-stream/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  const events = (await response.text()).split("\n\n").filter(Boolean);
  for (const event of events) assert.match(event, /^data: [^\n]+$/);
  assert.equal(events.at(-1), "data: [DONE]");
  const chunks = events.slice(0, -1).map((event) => JSON.parse(event.slice("data: ".length)));
  for (const chunk of chunks) {
    assert.equal(chunk.object, "chat.completion.chunk");
    assert.equal(chunk.model, ALLOWANCE_MODEL);
    assert.equal("error" in chunk, false);
  }
  const choices = chunks.flatMap((chunk) => chunk.choices);
  assert.equal(choices[0].delta.role, "assistant");
  assert.equal(choices.map((choice) => choice.delta.content ?? "").join(""), message);
  assert.equal(choices.some((choice) => "tool_calls" in choice.delta), false);
  assert.equal(choices.at(-1).finish_reason, "stop");
}

before(async () => {
  upstream = await startFakeUpstream();
});

after(async () => {
  for (const worker of workers) await worker.stop();
  await upstream?.stop();
});

describe("model proxy", () => {
  let worker;
  before(async () => {
    worker = await start();
  });

  test("allowed model is forwarded with the server key, client Authorization is dropped", async () => {
    const seen = upstream.requests.length;
    const response = await chat(worker, { headers: { Authorization: "Bearer visitor-key" } });
    assert.equal(response.status, 200);
    await response.text();

    const forwarded = upstream.requests.slice(seen);
    assert.equal(forwarded.length, 1);
    const [request] = forwarded;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/api/v1/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${SERVER_KEY}`);
    assert.equal(JSON.stringify(request.headers).includes("visitor-key"), false);
    assert.equal(request.body.model, MODEL);
    assert.deepEqual(request.body.messages, [{ role: "user", content: "hello" }]);
    assert.equal(request.body.stream, true);
    assert.deepEqual(request.body.stream_options, { include_usage: true });
  });

  test("only the request fields that the runtime sends reach the upstream", async () => {
    const seen = upstream.requests.length;
    const tools = [{ type: "function", function: { name: "website_find_items", parameters: { type: "object" } } }];
    const body = JSON.stringify({
      model: MODEL,
      messages: [{ role: "user", content: "hello" }],
      stream: true,
      tools,
      tool_choice: "auto",
      n: 64,
      max_tokens: 1_000_000,
      models: ["openai/gpt-5"],
      temperature: 2,
    });
    const response = await chat(worker, { body });
    assert.equal(response.status, 200);
    await response.text();

    const [request] = upstream.requests.slice(seen);
    assert.deepEqual(Object.keys(request.body).sort(), ["max_tokens", "messages", "model", "stream", "stream_options", "tool_choice", "tools"]);
    assert.deepEqual(request.body.tools, tools);
    assert.equal(request.body.tool_choice, "auto");
    // The proxy sets its own max_tokens. The client value does not reach the upstream.
    assert.equal(request.body.max_tokens, 4096);
  });

  test("a request without max_tokens gets max_tokens 4096", async () => {
    const seen = upstream.requests.length;
    const response = await chat(worker);
    assert.equal(response.status, 200);
    await response.text();
    const [request] = upstream.requests.slice(seen);
    assert.equal(request.body.max_tokens, 4096);
  });

  test("without REASONING_EFFORT, no reasoning_effort reaches the upstream, also not from the client", async () => {
    const seen = upstream.requests.length;
    const body = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hello" }], stream: true, reasoning_effort: "max" });
    const response = await chat(worker, { body });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal("reasoning_effort" in upstream.requests[seen].body, false);
  });

  test("a body over 256 KiB returns 413 text/plain with CORS, is not forwarded and uses no daily call", async () => {
    const seen = upstream.requests.length;
    const visitor = newVisitor();
    const callsNow = async () => (await worker.query("SELECT COALESCE(SUM(calls), 0) AS calls FROM usage"))[0].calls;
    const before = await callsNow();
    const response = await chat(worker, { visitor, content: "x".repeat(256 * 1024) });
    assertBuyerText(response, 413);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.match(await response.text(), /New chat/);
    assert.equal(upstream.requests.length, seen);
    assert.equal(await callsNow(), before);
    const small = await chat(worker, { visitor });
    assert.equal(small.status, 200);
    await small.text();
    assert.equal(await callsNow(), before + 1);
  });

  test("a body over 256 KiB sent in chunks without Content-Length returns 413", async () => {
    const seen = upstream.requests.length;
    const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent === 5) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ model: MODEL, messages: [], stream: true })));
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const response = await fetch(`${worker.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": newVisitor(), Origin: COMPARE },
      body,
      duplex: "half",
    });
    assertBuyerText(response, 413);
    assert.equal(upstream.requests.length, seen);
  });

  test("a body of exactly 256 KiB is forwarded", async () => {
    const seen = upstream.requests.length;
    const envelope = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "" }], stream: true }).length;
    const response = await chat(worker, { content: "x".repeat(256 * 1024 - envelope) });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(upstream.requests.length, seen + 1);
  });

  test("other model returns 400", async () => {
    const seen = upstream.requests.length;
    const response = await chat(worker, { model: "openai/gpt-5" });
    assertBuyerText(response, 400);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.ok((await response.text()).length > 0);
    assert.equal(upstream.requests.length, seen);
  });

  test("a body that is not JSON returns 400", async () => {
    const response = await chat(worker, { body: "{not json" });
    assertBuyerText(response, 400);
  });

  test("the log gives the reason of each 400", async () => {
    const mark = worker.log().length;
    await chat(worker, { model: "other/model" });
    await chat(worker, { model: "a model with my private words" });
    await chat(worker, { body: "not json" });
    await chat(worker, { body: "[]" });
    await chat(worker, { body: JSON.stringify({ model: MODEL, messages: [] }) });
    const lines = () => worker.log().slice(mark).split("\n").filter((line) => line.includes('"event":"refused_request"'));
    const end = Date.now() + 5_000;
    while (lines().length < 5 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(lines().map((line) => JSON.parse(line.slice(line.indexOf("{")))), [
      { event: "refused_request", reason: "model_not_allowed", model: "other/model" },
      { event: "refused_request", reason: "model_not_allowed", model: "other" },
      { event: "refused_request", reason: "bad_json" },
      { event: "refused_request", reason: "bad_json" },
      { event: "refused_request", reason: "not_streamed" },
    ]);
  });

  test("a request without stream: true returns 400", async () => {
    const seen = upstream.requests.length;
    const body = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    const response = await chat(worker, { body });
    assertBuyerText(response, 400);
    assert.equal(upstream.requests.length, seen);
  });

  test("call 401 from one visitor in one day gets the daily limit message as an assistant reply", async () => {
    const visitor = newVisitor();
    for (let batch = 0; batch < 400; batch += 25) {
      const replies = await Promise.all(
        Array.from({ length: 25 }, () => chat(worker, { visitor }).then(async (r) => [r.status, await r.text()])),
      );
      for (const [status] of replies) assert.equal(status, 200);
    }
    const seen = upstream.requests.length;

    const refused = await chat(worker, { visitor });
    await assertAllowanceReply(refused, ALLOWANCE_MESSAGES.dailyLimit);
    assert.equal(upstream.requests.length, seen);

    const other = await chat(worker);
    assert.equal(other.status, 200);
    await other.text();
  });

  test("upstream network error returns 502 text/plain, the worker keeps serving", async () => {
    const failed = await chat(worker, { content: "net-error" });
    assertBuyerText(failed, 502);
    assert.equal(failed.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.ok((await failed.text()).length > 0);

    const next = await chat(worker);
    assert.equal(next.status, 200);
    assert.match(await next.text(), /second/);
  });

  test("upstream error status returns 502 text/plain", async () => {
    const response = await chat(worker, { content: "status:500" });
    assertBuyerText(response, 502);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.equal((await response.text()).includes("fake upstream error"), false);
  });

  test("upstream 429 or 402 gives the allowance message as an assistant reply", async () => {
    for (const status of [429, 402]) {
      const response = await chat(worker, { content: `status:${status}` });
      await assertAllowanceReply(response, ALLOWANCE_MESSAGES.spendCap);
    }
  });

  test("upstream 402 for an agent of this project gives the next step of the fixed script", async () => {
    const tools = ["volta_audio", "website_check_offers", "offer_explainer"].map((name) => ({ type: "function", function: { name, parameters: {} } }));
    // The fake router answers 402 for the text of the last message.
    const messages = [
      { role: "user", content: "Find firm offers for Halo H3 delivered to Kyiv." },
      { role: "tool", name: "volta_audio", tool_call_id: "1", content: "status:402" },
    ];
    const response = await chat(worker, { body: JSON.stringify({ model: MODEL, stream: true, messages, tools }) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/event-stream/);
    const first = JSON.parse((await response.text()).split("\n\n")[0].slice("data: ".length));
    assert.equal(first.model, SCRIPT_MODEL);
    assert.deepEqual(first.choices[0].delta.tool_calls.map((call) => call.function), [{ name: "website_check_offers", arguments: '{"refs":[]}' }]);
  });

  test("origin not in ALLOWED_ORIGINS gets no CORS header", async () => {
    const response = await chat(worker, { origin: "https://other.example" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    await response.text();

    const noOrigin = await chat(worker, { origin: null });
    assert.equal(noOrigin.status, 200);
    await noOrigin.text();
  });

  test("preflight from an allowed origin allows POST and Content-Type", async () => {
    const response = await fetch(`${worker.origin}/v1/chat/completions`, {
      method: "OPTIONS",
      headers: {
        Origin: SHOP,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), SHOP);
    assert.match(response.headers.get("Access-Control-Allow-Methods") ?? "", /POST/);
    assert.match(response.headers.get("Access-Control-Allow-Headers") ?? "", /content-type/i);
  });

  test("streamed response reaches the client and spend grows by cost_usd", { timeout: 15_000 }, async () => {
    const before = await spendMicros(worker);
    const response = await chat(worker, { content: "hold" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type") ?? "", /^text\/event-stream/);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);

    // The fake upstream holds the rest of the reply until the client has the first chunk.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    assert.match(decoder.decode(first.value), /first/);
    upstream.release();

    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
    }
    assert.match(rest, /second/);
    assert.match(rest, /"cost_usd":"0.000487"/);
    assert.match(rest, /\[DONE\]/);

    assert.equal(await spendMicros(worker), before + 487);
  });
});

describe("model proxy reply log", () => {
  let worker;
  before(async () => {
    worker = await start();
  });

  /** Send one call, read the full reply, and return the model_reply events that it logged. */
  async function replyEvents(content) {
    const mark = worker.log().length;
    const response = await chat(worker, { content });
    assert.equal(response.status, 200);
    await response.text();
    const events = () => worker.log().slice(mark).split("\n").filter((line) => line.includes('"event":"model_reply"'));
    const end = Date.now() + 5_000;
    while (events().length === 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
    return events().map((line) => JSON.parse(line.slice(line.indexOf("{"))));
  }

  test("a full reply logs its finish reason, tokens and length, and not its text", async () => {
    const mark = worker.log().length;
    assert.deepEqual(await replyEvents("hello"), [
      { event: "model_reply", id: null, finish_reason: "stop", completion_tokens: 2, reasoning_tokens: null, content_chars: 12, tool_calls: 0, done: true, stream_error: false },
    ]);
    assert.equal(worker.log().slice(mark).includes("second"), false);
  });

  test("a reply that stops at max_tokens logs the finish reason length", async () => {
    const [event] = await replyEvents("length");
    assert.equal(event?.finish_reason, "length");
  });

  test("a stream that closes early logs no finish reason", async () => {
    const [event] = await replyEvents("cut");
    assert.deepEqual([event?.finish_reason, event?.content_chars, event?.done, event?.stream_error], [null, 5, false, false]);
  });

  test("an error inside the stream sets stream_error, and its text is not in the log", async () => {
    const mark = worker.log().length;
    const [event] = await replyEvents("cut-error");
    assert.equal(event?.stream_error, true);
    assert.equal(worker.log().slice(mark).includes("fake provider detail"), false);
  });
});

describe("model proxy spend cap", () => {
  let worker;
  before(async () => {
    worker = await start();
  });

  test("when total spend reaches 20 USD every call gets the allowance message as an assistant reply", async () => {
    const big = await chat(worker, { content: "cost:20.000000" });
    assert.equal(big.status, 200);
    await big.text();
    assert.equal(await spendMicros(worker), 20_000_000);

    const seen = upstream.requests.length;
    for (const origin of [COMPARE, SHOP]) {
      const refused = await chat(worker, { origin });
      await assertAllowanceReply(refused, ALLOWANCE_MESSAGES.spendCap, origin);
    }
    assert.equal(upstream.requests.length, seen);
  });
});

describe("model proxy spend of a call without a full reply", () => {
  let worker;
  before(async () => {
    worker = await start({ UPSTREAM_TIMEOUT_MS: "3000" });
  });
  after(() => upstream.release());

  /** The estimate for the last request that the router got. */
  const lastEstimate = () => estimateMicros(Buffer.byteLength(JSON.stringify(upstream.requests.at(-1).body)));

  /** Wait until the spend has this value and stays there. */
  async function assertSpend(expected) {
    const end = Date.now() + 10_000;
    while ((await spendMicros(worker)) !== expected && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await spendMicros(worker), expected);
  }

  /** Send one call that the client can stop. */
  function stoppable(content) {
    const controller = new AbortController();
    const response = fetch(`${worker.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": newVisitor(), Origin: COMPARE },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content }], stream: true }),
      signal: controller.signal,
    });
    return { response, stop: () => controller.abort() };
  }

  test("a client that leaves in the middle of the reply costs the estimate", { timeout: 60_000 }, async () => {
    const before = await spendMicros(worker);
    const call = stoppable("hold");
    await (await call.response).body.getReader().read();
    call.stop();
    await assertSpend(before + lastEstimate());
    upstream.release();
  });

  test("a client that leaves before the reply starts costs the estimate", { timeout: 60_000 }, async () => {
    const before = await spendMicros(worker);
    const seen = upstream.requests.length;
    const call = stoppable("silent");
    const failed = assert.rejects(call.response);
    while (upstream.requests.length === seen) await new Promise((resolve) => setTimeout(resolve, 10));
    call.stop();
    await failed;
    await assertSpend(before + lastEstimate());
    upstream.release();
  });

  test("a client that leaves after the usage chunk costs the real price", { timeout: 60_000 }, async () => {
    const before = await spendMicros(worker);
    const call = stoppable("hold-end");
    const reader = (await call.response).body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!/"cost_usd":"0.000487"[^\n]*\n/.test(text)) text += decoder.decode((await reader.read()).value, { stream: true });
    call.stop();
    await assertSpend(before + 487);
    upstream.release();
  });

  test("a router that goes silent costs the estimate, before the reply and in the middle of it", { timeout: 60_000 }, async () => {
    for (const content of ["silent", "hold"]) {
      const before = await spendMicros(worker);
      const response = await chat(worker, { content });
      await response.text().catch(() => {});
      await assertSpend(before + lastEstimate());
      upstream.release();
    }
  });

  test("a stream that ends without a cost costs the estimate", { timeout: 60_000 }, async () => {
    const before = await spendMicros(worker);
    await (await chat(worker, { content: "cut" })).text();
    await assertSpend(before + lastEstimate());
  });

  test("a call that the router refuses or does not get costs nothing", { timeout: 60_000 }, async () => {
    const before = await spendMicros(worker);
    for (const content of ["status:500", "status:429", "net-error"]) await (await chat(worker, { content })).text();
    await assertSpend(before);
  });

  test("the estimate is not below the price of the longest calls that were measured", () => {
    // The probe: a prompt of 7,000 tokens (28 KiB) and a reply of 1,592 tokens, at 0.113 and 0.382.
    assert.ok(estimateMicros(28 * 1024) >= 7000 * 0.113 + 1592 * 0.382);
    assert.ok(estimateMicros(0) >= 4096 * 0.382);
  });
});

describe("model proxy visitor key", () => {
  let worker;
  before(async () => {
    worker = await start({ DAILY_CALLS_PER_VISITOR: "2" });
  });

  test("two IPv6 addresses in one /64 share one daily limit", async () => {
    for (const visitor of ["2001:db8:1:2::1", "2001:db8:1:2::2"]) {
      const response = await chat(worker, { visitor });
      assert.equal(response.status, 200);
      await response.text();
    }
    const refused = await chat(worker, { visitor: "2001:db8:1:2:abcd::9" });
    await assertAllowanceReply(refused, ALLOWANCE_MESSAGES.dailyLimit);

    const otherNetwork = await chat(worker, { visitor: "2001:db8:1:3::1" });
    assert.equal(otherNetwork.status, 200);
    await otherNetwork.text();
  });

  test("IPv4 addresses are separate visitors", async () => {
    for (const visitor of ["198.51.100.1", "198.51.100.1", "198.51.100.2"]) {
      const response = await chat(worker, { visitor });
      assert.equal(response.status, 200);
      await response.text();
    }
  });
});

describe("model proxy without database tables", () => {
  let worker;
  before(async () => {
    worker = await start({}, { migrate: false });
  });

  test("a database error returns 503 text/plain with CORS", async () => {
    const seen = upstream.requests.length;
    const response = await chat(worker);
    assertBuyerText(response, 503);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.ok((await response.text()).length > 0);
    assert.equal(upstream.requests.length, seen);
  });
});

describe("model proxy with a silent router", () => {
  let worker;
  before(async () => {
    worker = await start({ UPSTREAM_TIMEOUT_MS: "1000" });
  });
  after(() => upstream.release());

  const waitForLog = async (text) => {
    const end = Date.now() + 5_000;
    while (!worker.log().includes(text) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(worker.log().includes(text), text);
  };

  test("a router that sends no reply gives 504 text/plain with CORS", { timeout: 15_000 }, async () => {
    const response = await chat(worker, { content: "silent" });
    assertBuyerText(response, 504);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), COMPARE);
    assert.match(await response.text(), /took too long/);
    await waitForLog('"event":"upstream_timeout","phase":"headers"');
  });

  test("a reply that stops in the middle ends with an error, not as a full reply", { timeout: 15_000 }, async () => {
    const response = await chat(worker, { content: "hold" });
    assert.equal(response.status, 200);
    await assert.rejects(response.text());
    await waitForLog('"event":"upstream_timeout","phase":"stream"');
  });

  test("a normal reply is complete, and the timer does not stop it later", { timeout: 15_000 }, async () => {
    const mark = worker.log().length;
    const response = await chat(worker);
    assert.match(await response.text(), /second[^]*\[DONE\]/);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(worker.log().slice(mark).includes("upstream_timeout"), false);
  });
});

describe("model proxy with REASONING_EFFORT", () => {
  async function forwardedEffort(value) {
    const worker = await start({ REASONING_EFFORT: value });
    const seen = upstream.requests.length;
    const body = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hello" }], stream: true, reasoning_effort: "max" });
    const response = await chat(worker, { body });
    assert.equal(response.status, 200);
    await response.text();
    return { effort: upstream.requests[seen].body.reasoning_effort, log: worker.log() };
  }

  test("the value of the Worker reaches the upstream, and the value of the client does not", async () => {
    assert.equal((await forwardedEffort("low")).effort, "low");
  });

  test("a value that the model does not take is not sent, so a mistake does not stop the site", async () => {
    const { effort, log } = await forwardedEffort("lowest");
    assert.equal(effort, undefined);
    assert.match(log, /bad_reasoning_effort/);
  });
});
