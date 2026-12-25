// The A2A endpoint of the promise ledger: /a2a (Task 24, step 2).
//
// The Agent Card of the comparison site (worker/src/agent-card.template.json)
// names this endpoint as its JSON-RPC interface of A2A 1.0. The agent has one skill: it
// reads the ledger of one shop, as GET /ledger/promises?shop= and the MCP tool
// get_shop_promises do. No model takes part.
//
// SendMessage takes the shop from a data part ({ "shop": "<URL>" }) or from the first URL in
// a text part, and keeps only the origin of the URL. The answer is a Message, never a Task:
// the agent keeps no tasks. So GetTask and CancelTask give TaskNotFoundError, and ListTasks
// gives an empty list. The card declares no streaming and no extended card, so
// SendStreamingMessage, SubscribeToTask and GetExtendedAgentCard give
// UnsupportedOperationError (A2A 1.0, section 3.3.4). The push notification methods give
// PushNotificationNotSupportedError.
//
// A2A 1.0 says that a request without A2A-Version uses version 0.3. This endpoint serves only
// 1.0, so such a request gets VersionNotSupportedError.

import { readLimited } from "./body.js";
import { log, logRpc, shortName } from "./call-log.js";
import { shopPromises } from "./ledger.js";

export const A2A_PATH = "/a2a";

const VERSION = "1.0";
const MAX_BODY_BYTES = 8 * 1024;
const URL_IN_TEXT = /https?:\/\/[^\s"'<>()[\]{}]+/i;
// A sentence can end right after a URL, as in "Check https://shop.example." These characters
// at the end of a URL in text are punctuation, not part of the URL.
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const EXAMPLE_SHOP = "https://voltaudio-shop.pages.dev";
// The answer to a message without a shop: what the agent does, and a message that works.
const GUIDE_PARTS = [
  {
    text:
      "I read the public promise ledger of Firm Offer: which signed offers a shop made, and how many of them it kept or broke. " +
      `Send a shop origin in a text part, such as "What did ${EXAMPLE_SHOP} promise?", or in a data part: {"shop": "${EXAMPLE_SHOP}"}. ` +
      "The next part of this message holds an example of a full message.",
  },
  {
    data: { example_message: { role: "ROLE_USER", messageId: "example-1", parts: [{ data: { shop: EXAMPLE_SHOP } }] } },
    mediaType: "application/json",
  },
];
const CORS = { "Access-Control-Allow-Origin": "*" };

// JSON-RPC codes of A2A 1.0, section 5.4 and 9.5 of the specification.
const ERRORS = {
  parse: [-32700, "Invalid JSON payload"],
  invalidRequest: [-32600, "Request payload validation error"],
  methodNotFound: [-32601, "Method not found"],
  invalidParams: [-32602, "Invalid parameters"],
  internal: [-32603, "Internal error"],
  taskNotFound: [-32001, "Task not found"],
  pushNotSupported: [-32003, "Push notifications are not supported"],
  unsupported: [-32004, "This operation is not supported"],
  versionNotSupported: [-32009, "Protocol version not supported"],
};

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function reply(status, body) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...CORS } });
}

function rpcResult(id, result) {
  return reply(200, { jsonrpc: "2.0", id, result });
}

function rpcError(id, [code, message], { status = 200, detail } = {}) {
  return reply(status, { jsonrpc: "2.0", id, error: { code, message: detail ? `${message}: ${detail}` : message } });
}

/** Return the shop origin that a user message names, or null. */
function shopIn(parts) {
  for (const part of parts) {
    const candidate = isPlainObject(part.data) && typeof part.data.shop === "string" ? part.data.shop : null;
    const text = candidate ?? (typeof part.text === "string" ? part.text.match(URL_IN_TEXT)?.[0].replace(TRAILING_PUNCTUATION, "") : null);
    if (!text) continue;
    try {
      return new URL(text).origin;
    } catch {
      // The text looked like a URL, but it is not one. Try the next part.
    }
  }
  return null;
}

function agentMessage(request, parts) {
  const message = { role: "ROLE_AGENT", messageId: crypto.randomUUID(), parts };
  if (typeof request.contextId === "string" && request.contextId !== "") message.contextId = request.contextId;
  return { message };
}

function summary(record) {
  const overdue =
    record.overdue > 0
      ? ` ${record.overdue} overdue: the delivery date passed and nobody reported the outcome. This is not a broken promise.`
      : "";
  const waiting =
    record.watchdog?.waiting > 0 ? ` ${record.watchdog.waiting} more passed the delivery date without a reported outcome, and wait for the overdue mark.` : "";
  const lastRun = record.watchdog?.last_run_at;
  const checked = lastRun ? ` The watchdog last checked the ledger at ${lastRun}.` : "";
  const { demo, delivery } = record;
  const reported = ({ on_time: onTime, late }) =>
    onTime + late > 0 ? ` Deliveries that the shop reported, and nobody else confirmed: ${onTime} on time, ${late} late.` : "";
  return (
    `${record.shop}: ${record.count} signed promises in the Firm Offer ledger, demo data apart: ${record.kept} kept and ${record.broken} broken ` +
    `by the shop's signed answer to a reservation.${reported(delivery)}${overdue}${waiting} ` +
    `Demo data (promises for a demo item, and records that the operator added): ${demo.count} promises, ${demo.kept} kept, ${demo.broken} broken.${reported(delivery.demo)}` +
    checked
  );
}

async function sendMessage(id, params, env, seen) {
  const message = isPlainObject(params) ? params.message : null;
  const valid =
    isPlainObject(message) &&
    message.role === "ROLE_USER" &&
    typeof message.messageId === "string" &&
    message.messageId !== "" &&
    Array.isArray(message.parts) &&
    message.parts.length > 0 &&
    message.parts.every(isPlainObject);
  if (!valid) return rpcError(id, ERRORS.invalidParams, { detail: "params.message must be a user message with a messageId and parts" });

  const shop = shopIn(message.parts);
  const record = shop ? await shopPromises(env, shop) : null;
  if (!record) {
    // A normal answer, not a refusal: some clients send such a message each minute.
    seen.note = "no_shop_in_message";
    return rpcResult(id, agentMessage(message, GUIDE_PARTS));
  }
  return rpcResult(id, agentMessage(message, [{ text: summary(record) }, { data: record, mediaType: "application/json" }]));
}

function handleMessage({ id, method, params }, env, seen) {
  switch (method) {
    case "SendMessage":
      return sendMessage(id, params, env, seen);
    case "GetTask":
    case "CancelTask":
      return rpcError(id, ERRORS.taskNotFound);
    case "ListTasks":
      return rpcResult(id, { tasks: [], nextPageToken: "", pageSize: 0, totalSize: 0 });
    case "SendStreamingMessage":
    case "SubscribeToTask":
    case "GetExtendedAgentCard":
      return rpcError(id, ERRORS.unsupported);
    case "CreateTaskPushNotificationConfig":
    case "GetTaskPushNotificationConfig":
    case "ListTaskPushNotificationConfigs":
    case "DeleteTaskPushNotificationConfig":
      return rpcError(id, ERRORS.pushNotSupported);
    default:
      return rpcError(id, ERRORS.methodNotFound, { detail: String(method) });
  }
}

async function handlePost(request, env, seen) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/(a2a\+)?json\s*(;|$)/i.test(type)) return reply(415, { error: "unsupported_media_type" });
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return reply(413, { error: "payload_too_large" });
  const text = await readLimited(request.body, MAX_BODY_BYTES);
  if (text === null) return reply(413, { error: "payload_too_large" });

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return rpcError(null, ERRORS.parse, { status: 400 });
  }
  const isRequest =
    isPlainObject(message) &&
    message.jsonrpc === "2.0" &&
    typeof message.method === "string" &&
    (typeof message.id === "string" || Number.isInteger(message.id));
  if (!isRequest) return rpcError(null, ERRORS.invalidRequest, { status: 400 });

  seen.method = shortName(message.method);
  // The version comes from the A2A-Version header or from the query string. Empty means 0.3.
  const asked = request.headers.get("A2A-Version") ?? new URL(request.url).searchParams.get("A2A-Version") ?? "";
  seen.version = asked.trim() === "" ? null : shortName(asked.trim());
  if (asked.trim() !== VERSION) {
    return rpcError(message.id, ERRORS.versionNotSupported, { detail: `${asked.trim() || "0.3"}, supported: ${VERSION}` });
  }
  return handleMessage(message, env, seen);
}

/**
 * Handle OPTIONS and POST on A2A_PATH. Other methods get 405.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment with DB.
 * :returns: The reply.
 */
export async function handleA2a(request, env) {
  try {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, A2A-Version, A2A-Extensions",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method === "POST") {
      const seen = { method: null, version: null };
      const response = await handlePost(request, env, seen);
      await logRpc("a2a", seen, response);
      return response;
    }
    return new Response(null, { status: 405, headers: { ...CORS, Allow: "POST, OPTIONS" } });
  } catch (error) {
    log("a2a_error", { method: request.method, message: String(error?.message ?? error) });
    return rpcError(null, ERRORS.internal, { status: 503 });
  }
}
