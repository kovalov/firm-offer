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
//      from the last chunk of the stream that the router sends.
//   4. The size of one call: a body over MAX_BODY_BYTES gets 413, and the proxy sets
//      max_tokens to MAX_TOKENS. Without these two limits one call from a script can cost
//      as much as the whole context of the model, and the daily limit does not help.
// When limit 2 or 3 stops a call, or the site's own key has no allowance left, the reply is
// HTTP 200 with the message as a normal assistant answer, in the stream format of the router
// and without an "error" object. The contest check counts 402, 408, 429 and 5xx as a router
// that is down. The page finds the message by its text (shared/model-allowance.js).
// Every other refusal is HTTP 4xx or 5xx with Content-Type: text/plain. The runtime shows
// that text to the buyer as it is. Limit 4 stays a 413: it is not about the allowance, and
// the proxy refuses the body before it can read which reply format the client wants.
// Every reply has the CORS header for an origin in ALLOWED_ORIGINS.
// The proxy does not refuse other origins: scripts can call it anyway, and the contest
// check sends its model request from a script.

import { ALLOWANCE_MESSAGES } from "../../shared/model-allowance.js";
import { allowanceStream } from "./allowance-reply.js";
import { createUsageScanner, parseCostMicros } from "./sse-usage.js";

export const PROXY_PATH = "/v1/chat/completions";

const MESSAGES = {
  badJson: "The request to the model is not valid JSON.",
  notStreamed: "This model service accepts only streamed requests (stream: true).",
  badModel: (models) => `This site pays only for the model ${models.join(", ")}. To use a different model, add your own key in ⚙ AI model settings.`,
  upstreamDown: "The model service did not answer. Try again in a minute, or add your own key in ⚙ AI model settings.",
  serviceError: "The model service of this site has a problem. Try again later, or add your own key in ⚙ AI model settings.",
  tooLarge: "This conversation is too long for the free model of this site. Click New chat and send your request again.",
};

// The largest request body that the proxy forwards. The longest prompt of the probe was
// about 7,000 tokens (about 28 KiB), so a normal conversation stays far below this limit.
export const MAX_BODY_BYTES = 256 * 1024;
// The max_tokens of each forwarded call. The longest reply of the probe was 1,592 tokens.
export const MAX_TOKENS = 4096;

// The request fields that the runtime sends (runtime/llm.js). The proxy forwards only
// these, so a script cannot add fields such as n that make one call cost more.
const FORWARDED_FIELDS = ["model", "messages", "stream", "tools", "tool_choice"];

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

function allowanceReply(message, cors) {
  return new Response(allowanceStream(message), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/**
 * Return the part of the address that identifies a visitor: the full IPv4 address, or
 * the first four groups (the /64 prefix) of an IPv6 address.
 */
export function visitorKey(ip) {
  if (!ip.includes(":")) return ip;
  // An IPv4-mapped IPv6 address, such as ::ffff:203.0.113.9, is one IPv4 visitor.
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":") + "::/64";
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
 * Copy the router's stream to the client without buffering, and read the cost on the way.
 * The spend is written before the client stream closes, so a client that has read the
 * whole reply sees the new spend.
 */
function meterStream(body, env) {
  const scanner = createUsageScanner();
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        scanner.push(chunk);
        controller.enqueue(chunk);
      },
      async flush() {
        const { costMicros, sawUsage } = scanner.finish();
        if (costMicros === null) {
          log(sawUsage ? "usage_without_cost" : "stream_without_usage");
          return;
        }
        try {
          await addSpend(env, costMicros);
        } catch (error) {
          log("spend_write_failed", { costMicros, error: String(error) });
        }
      },
    }),
  );
}

/**
 * Handle OPTIONS and POST on PROXY_PATH.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment: DB, OTARI_API_KEY and the [vars] of wrangler.toml.
 * :returns: The reply for the browser.
 */
export async function handleProxy(request, env) {
  const cors = corsHeaders(request, env);
  try {
    return await proxy(request, env, cors);
  } catch (error) {
    // A D1 error, for example a database without the migrations. Answer with text and
    // CORS, so that the buyer sees a message and not only "could not connect".
    log("proxy_error", { error: String(error) });
    return textReply(503, MESSAGES.serviceError, cors);
  }
}

async function proxy(request, env, cors) {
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
    return textReply(400, MESSAGES.badJson, cors);
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return textReply(400, MESSAGES.badJson, cors);
  }

  const models = list(env.ALLOWED_MODELS);
  if (!models.includes(body.model)) {
    return textReply(400, MESSAGES.badModel(models), cors);
  }
  if (body.stream !== true) {
    return textReply(400, MESSAGES.notStreamed, cors);
  }

  const capMicros = parseCostMicros(String(env.SPEND_CAP_USD));
  if (capMicros === null || (await spendMicros(env)) >= capMicros) {
    log("refused_spend_cap");
    return allowanceReply(ALLOWANCE_MESSAGES.spendCap, cors);
  }
  const calls = await countCall(env, request);
  if (calls > Number(env.DAILY_CALLS_PER_VISITOR)) {
    log("refused_daily_limit", { calls });
    return allowanceReply(ALLOWANCE_MESSAGES.dailyLimit, cors);
  }

  const forwarded = { stream_options: { include_usage: true } };
  for (const field of FORWARDED_FIELDS) {
    if (field in body) forwarded[field] = body[field];
  }
  forwarded.max_tokens = MAX_TOKENS;
  let upstream;
  try {
    upstream = await fetch(`${env.UPSTREAM_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OTARI_API_KEY}` },
      body: JSON.stringify(forwarded),
    });
  } catch (error) {
    log("upstream_unreachable", { error: String(error) });
    return textReply(502, MESSAGES.upstreamDown, cors);
  }
  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    log("upstream_error", { status: upstream.status, detail: detail.slice(0, 500) });
    if (UPSTREAM_ALLOWANCE_STATUSES.has(upstream.status)) return allowanceReply(ALLOWANCE_MESSAGES.spendCap, cors);
    return textReply(502, MESSAGES.upstreamDown, cors);
  }

  return new Response(meterStream(upstream.body, env), {
    status: 200,
    headers: {
      "Content-Type": upstream.headers.get("Content-Type") ?? "text/event-stream",
      "Cache-Control": "no-cache",
      ...cors,
    },
  });
}
