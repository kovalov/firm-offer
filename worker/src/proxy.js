// The model proxy: POST /v1/chat/completions (Task 16).
//
// The comparison site and the shops call the model through this proxy with no key
// ("publisher_funded" in agent-manifest.json). The proxy adds the site's Otari key and
// forwards the call. It keeps four limits, because anyone can call the public URL:
//   1. Only the models in ALLOWED_MODELS.
//   2. DAILY_CALLS_PER_VISITOR calls for each visitor in each UTC day. A visitor is the
//      SHA-256 of the day and the CF-Connecting-IP address. For IPv6 the proxy uses the
//      /64 prefix, because one client can change addresses inside its /64.
//   3. SPEND_CAP_USD for all visitors together. The cost of each call is usage.cost_usd
//      from the last chunk of the stream that the router sends. A call that stops before
//      that chunk counts with an estimate: see estimateMicros and holdSpend.
//   4. The size of one call: a body over MAX_BODY_BYTES gets 413, and the proxy sets
//      max_tokens to MAX_TOKENS. Without these two limits one call from a script can cost
//      as much as the whole context of the model, and the daily limit does not help.
// The proxy also limits the time: see UPSTREAM_TIMEOUT_MS.
// When limit 2 or 3 stops a call, or the site's own key has no allowance left, the reply is
// HTTP 200 with the message as a normal assistant answer, in the stream format of the router
// and without an "error" object. The contest check counts 402, 408, 429 and 5xx as a router
// that is down. The page finds the message by its text (shared/model-allowance.js).
// For the agents of this project a fixed script answers in its place (scripted-reply.js), so
// the page still works without a model. Each such answer says that no model wrote it.
// Every other refusal is HTTP 4xx or 5xx with Content-Type: text/plain. The runtime shows
// that text to the buyer as it is. Limit 4 stays a 413: it is not about the allowance, and
// the proxy refuses the body before it can read which reply format the client wants.
// Every reply has the CORS header for an origin in ALLOWED_ORIGINS.
// The proxy does not refuse other origins: scripts can call it anyway, and the contest
// check sends its model request from a script.

import { ALLOWANCE_MESSAGES } from "../../shared/model-allowance.js";
import { visitorKey } from "../../shared/visitor-key.js";
import { allowanceStream } from "./allowance-reply.js";
import { log, shortName } from "./call-log.js";
import { scriptedReply } from "./scripted-reply.js";
import { createUsageScanner, parseCostMicros } from "./sse-usage.js";

export const PROXY_PATH = "/v1/chat/completions";

const MESSAGES = {
  badJson: "The request to the model is not valid JSON.",
  notStreamed: "This model service accepts only streamed requests (stream: true).",
  badModel: (models) => `This site pays only for the model ${models.join(", ")}. To use a different model, add your own key in ⚙ AI model settings.`,
  upstreamDown: "The model service did not answer. Try again in a minute, or add your own key in ⚙ AI model settings.",
  upstreamSlow: "The model service took too long to answer. Try again in a minute, or add your own key in ⚙ AI model settings.",
  serviceError: "The model service of this site has a problem. Try again later, or add your own key in ⚙ AI model settings.",
  tooLarge: "This conversation is too long for the free model of this site. Click New chat and send your request again.",
};

// The largest request body that the proxy forwards. The longest prompt of the probe was
// about 7,000 tokens (about 28 KiB), so a normal conversation stays far below this limit.
export const MAX_BODY_BYTES = 256 * 1024;
// The max_tokens of each forwarded call. The longest reply of the probe was 1,592 tokens.
export const MAX_TOKENS = 4096;

// The longest time without a byte from the router: before the reply starts, and between two
// pieces of the reply. The runtime stops the whole message of the buyer after 90 seconds, so
// without this limit one silent call takes the time of all the other shops. The slowest full
// reply on production in December 2026 took 18.5 seconds. The variable UPSTREAM_TIMEOUT_MS
// replaces this value in the tests.
const UPSTREAM_TIMEOUT_MS = 30_000;

// The prices for the estimate of a call, in US dollars for one million tokens, which is the
// same number as micro-USD for one token. They are the list prices of qwen3.8-flash in the
// EU and international regions (December 2026). The replies of Otari show a lower price
// (0.113 and 0.382), so the estimate is not too low. A new model in ALLOWED_MODELS needs its
// own prices here.
const INPUT_USD_PER_MILLION = 0.15;
const OUTPUT_USD_PER_MILLION = 0.47;
// The longest prompt of the probe had about 4 bytes for each token. A smaller number gives
// more tokens, so the estimate is not too low for other text.
const BYTES_PER_TOKEN = 3;

// The request fields that the runtime sends (runtime/llm.js). The proxy forwards only
// these, so a script cannot add fields such as n that make one call cost more.
const FORWARDED_FIELDS = ["model", "messages", "stream", "tools", "tool_choice"];

// How much the model thinks before it answers. The variable REASONING_EFFORT of the Worker sets
// it, never the client. Without a value the model uses its own default ("xhigh" for
// qwen3.8-flash). These are the values that this model takes; it answers 400 to any other, so
// the proxy ignores another value.
const REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

// Upstream statuses that mean the site's own key has no allowance left.
const UPSTREAM_ALLOWANCE_STATUSES = new Set([402, 429]);

function list(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const headers = { Vary: "Origin" };
  if (origin && list(env.ALLOWED_ORIGINS).includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function textReply(status, message, cors) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

/**
 * Answer without a model: the fixed script when it knows the agent of this request
 * (scripted-reply.js), or else the message about the allowance.
 */
function allowanceReply(message, body, cors) {
  const scripted = scriptedReply(body);
  if (scripted !== null) log("scripted_reply");
  return new Response(scripted ?? allowanceStream(message), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

async function visitorHash(day, ip) {
  const bytes = new TextEncoder().encode(`${day}|${visitorKey(ip)}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Read the request body as text. Stop and return null when the body is larger than
 * MAX_BODY_BYTES. The proxy does not trust Content-Length: a chunked body has none.
 */
async function readBody(request) {
  const declared = Number(request.headers.get("Content-Length"));
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function spendMicros(env) {
  const row = await env.DB.prepare("SELECT total_micro_usd FROM spend WHERE id = 1").first();
  return row?.total_micro_usd ?? 0;
}

async function countCall(env, request) {
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const hash = await visitorHash(day, ip);
  const row = await env.DB.prepare(
    `INSERT INTO usage (day, visitor_hash, calls) VALUES (?1, ?2, 1)
     ON CONFLICT (day, visitor_hash) DO UPDATE SET calls = calls + 1
     RETURNING calls`,
  )
    .bind(day, hash)
    .first();
  return row.calls;
}

async function addSpend(env, micros) {
  await env.DB.prepare("UPDATE spend SET total_micro_usd = total_micro_usd + ?1 WHERE id = 1").bind(micros).run();
}

/**
 * Estimate the cost of one call before it starts, in micro-USD. The proxy cannot know if the
 * router stops the model when the reader leaves, so the estimate has the longest reply.
 */
export function estimateMicros(requestBytes) {
  return Math.ceil((requestBytes / BYTES_PER_TOKEN) * INPUT_USD_PER_MILLION + MAX_TOKENS * OUTPUT_USD_PER_MILLION);
}

/**
 * Add the estimate of a call to the spend when the call starts.
 *
 * The runtime stops calls (New chat, a new request, its time limit), and then no code of this
 * Worker is sure to run. So the estimate is written first, and the real cost replaces it at
 * the end. A call that never gets to its end keeps the estimate.
 *
 * :returns: settle(micros), which replaces the estimate, or the cost of an earlier settle,
 *   with this cost. It does not throw: after a failed write the earlier number stays.
 */
function holdSpend(env, ctx, estimate) {
  // The number that this call has in the spend now. Each write waits for the one before it.
  let counted = Promise.resolve(0);
  const settle = (micros) => {
    counted = counted.then(async (before) => {
      if (micros === before) return before;
      try {
        await addSpend(env, micros - before);
        return micros;
      } catch (error) {
        log("spend_write_failed", { costMicros: micros, error: String(error) });
        return before;
      }
    });
    ctx.waitUntil(counted);
    return counted;
  };
  settle(estimate);
  return settle;
}

/** Log how a reply ended, without its text. A reply that stops in mid-sentence shows why here. */
function logReply({ id, finishReason, completionTokens, reasoningTokens, contentChars, toolCalls, done, streamError }) {
  log("model_reply", {
    id,
    finish_reason: finishReason,
    completion_tokens: completionTokens,
    reasoning_tokens: reasoningTokens,
    content_chars: contentChars,
    tool_calls: toolCalls,
    done,
    stream_error: streamError,
  });
}

/**
 * Make a timer that aborts its signal when nobody calls touch() for limitMs.
 */
function idleTimer(limitMs) {
  const controller = new AbortController();
  let timer;
  const stop = () => clearTimeout(timer);
  const touch = () => {
    stop();
    timer = setTimeout(() => controller.abort(new DOMException("The model router was silent.", "TimeoutError")), limitMs);
  };
  touch();
  return { signal: controller.signal, touch, stop };
}

/**
 * Copy the router's stream to the client without buffering, and read the cost on the way.
 * The spend is written before the client stream closes, so a client that has read the
 * whole reply sees the new spend. When the connection to the router breaks, or the client
 * stops reading, flush() does not run: then there is no model_reply event, and the estimate
 * of holdSpend stays as the cost. It also stays when the stream ends without a cost. A client
 * that stops after the usage chunk still gives the real cost.
 * When the router is silent for too long, the client stream ends with an error, so the runtime
 * does not take the first part of a reply for the whole reply.
 */
function meterStream(body, settle, idle) {
  const scanner = createUsageScanner();
  return body.pipeThrough(
    new TransformStream({
      start(controller) {
        idle.signal.addEventListener("abort", () => {
          log("upstream_timeout", { phase: "stream" });
          controller.error(idle.signal.reason);
        });
      },
      transform(chunk, controller) {
        idle.touch();
        scanner.push(chunk);
        // Do not wait for the end: the client can leave now, and then flush() does not run.
        const costMicros = scanner.cost();
        if (costMicros !== null) settle(costMicros);
        controller.enqueue(chunk);
      },
      cancel() {
        idle.stop();
      },
      async flush() {
        idle.stop();
        const { costMicros, sawUsage } = scanner.finish();
        logReply(scanner.reply());
        if (costMicros === null) {
          log(sawUsage ? "usage_without_cost" : "stream_without_usage");
          return;
        }
        await settle(costMicros);
      },
    }),
  );
}

/**
 * Handle OPTIONS and POST on PROXY_PATH.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment: DB, OTARI_API_KEY and the [vars] of wrangler.toml.
 * :param ctx: The execution context. Its waitUntil keeps the writes of the spend alive when
 *   the client leaves.
 * :returns: The reply for the browser.
 */
export async function handleProxy(request, env, ctx) {
  const cors = corsHeaders(request, env);
  try {
    return await proxy(request, env, ctx, cors);
  } catch (error) {
    // A D1 error, for example a database without the migrations. Answer with text and
    // CORS, so that the buyer sees a message and not only "could not connect".
    log("proxy_error", { error: String(error) });
    return textReply(503, MESSAGES.serviceError, cors);
  }
}

async function proxy(request, env, ctx, cors) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "POST") {
    return textReply(405, "Use POST.", { ...cors, Allow: "POST, OPTIONS" });
  }

  const text = await readBody(request);
  if (text === null) {
    log("refused_body_too_large");
    return textReply(413, MESSAGES.tooLarge, cors);
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    log("refused_request", { reason: "bad_json" });
    return textReply(400, MESSAGES.badJson, cors);
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    log("refused_request", { reason: "bad_json" });
    return textReply(400, MESSAGES.badJson, cors);
  }

  const models = list(env.ALLOWED_MODELS);
  if (!models.includes(body.model)) {
    log("refused_request", { reason: "model_not_allowed", model: shortName(body.model) });
    return textReply(400, MESSAGES.badModel(models), cors);
  }
  if (body.stream !== true) {
    log("refused_request", { reason: "not_streamed" });
    return textReply(400, MESSAGES.notStreamed, cors);
  }

  const capMicros = parseCostMicros(String(env.SPEND_CAP_USD));
  if (capMicros === null || (await spendMicros(env)) >= capMicros) {
    log("refused_spend_cap");
    return allowanceReply(ALLOWANCE_MESSAGES.spendCap, body, cors);
  }
  const calls = await countCall(env, request);
  if (calls > Number(env.DAILY_CALLS_PER_VISITOR)) {
    log("refused_daily_limit", { calls });
    return allowanceReply(ALLOWANCE_MESSAGES.dailyLimit, body, cors);
  }

  const forwarded = { stream_options: { include_usage: true } };
  for (const field of FORWARDED_FIELDS) {
    if (field in body) forwarded[field] = body[field];
  }
  forwarded.max_tokens = MAX_TOKENS;
  if (REASONING_EFFORTS.has(env.REASONING_EFFORT)) forwarded.reasoning_effort = env.REASONING_EFFORT;
  else if (env.REASONING_EFFORT) log("bad_reasoning_effort", { value: shortName(env.REASONING_EFFORT) });
  const payload = new TextEncoder().encode(JSON.stringify(forwarded));
  const settle = holdSpend(env, ctx, estimateMicros(payload.byteLength));
  const idle = idleTimer(Number(env.UPSTREAM_TIMEOUT_MS) || UPSTREAM_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetch(`${env.UPSTREAM_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OTARI_API_KEY}` },
      body: payload,
      signal: idle.signal,
    });
  } catch (error) {
    idle.stop();
    if (idle.signal.aborted) {
      // The router has the request and can charge for it, so the estimate stays.
      log("upstream_timeout", { phase: "headers" });
      return textReply(504, MESSAGES.upstreamSlow, cors);
    }
    log("upstream_unreachable", { error: String(error) });
    await settle(0);
    return textReply(502, MESSAGES.upstreamDown, cors);
  }
  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    idle.stop();
    log("upstream_error", { status: upstream.status, detail: detail.slice(0, 500) });
    await settle(0);
    if (UPSTREAM_ALLOWANCE_STATUSES.has(upstream.status)) return allowanceReply(ALLOWANCE_MESSAGES.spendCap, body, cors);
    return textReply(502, MESSAGES.upstreamDown, cors);
  }

  return new Response(meterStream(upstream.body, settle, idle), {
    status: 200,
    headers: {
      "Content-Type": upstream.headers.get("Content-Type") ?? "text/event-stream",
      "Cache-Control": "no-cache",
      ...cors,
    },
  });
}
