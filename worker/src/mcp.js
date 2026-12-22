// The MCP server of the promise ledger: /mcp (Task 24, step 1).
//
// An MCP client, such as an agent in a chat app, reads the ledger with one tool:
// get_shop_promises. The tool gives the same record as GET /ledger/promises?shop=.
// The server uses the Streamable HTTP transport of the MCP revisions 2025-06-18 and
// 2025-11-25, without sessions:
// - Each POST holds one JSON-RPC message. The answer is one JSON body, never an event stream.
// - The server sends no Mcp-Session-Id. GET (an event stream) and DELETE (the end of a
//   session) get 405.
// - A notification or a response from the client gets 202 and no body.
// - A JSON-RPC batch gets 400. Revision 2025-03-26 requires batches, so the server does not
//   offer that revision.
// The ledger is public and the server uses no credentials, so every origin gets CORS *.

import { readLimited } from "./body.js";
import { log, logRpc, shortName } from "./call-log.js";
import { shopPromises } from "./ledger.js";

export const MCP_PATH = "/mcp";

// The first version is the one that the server sends when it does not know the client's version.
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18"];
const MAX_BODY_BYTES = 8 * 1024;
const SERVER_INFO = { name: "firm-offer-ledger", title: "Firm Offer promise ledger", version: "1.0.0" };
const INSTRUCTIONS =
  "Read the public ledger of Firm Offer. Shops sign promises of stock, price and delivery date, " +
  "and the Firm Offer comparison site records them. The stock outcome kept or broken comes from the shop's " +
  "signed answer to a reservation, never from the operator. The delivery date in delivery is the shop's own signed report: nobody else confirms it. Demo records (promises for a demo item, and records that the operator added) " +
  "count apart, in demo, and each such promise has demo: true.";

const CORS = { "Access-Control-Allow-Origin": "*" };

const PROMISE_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "integer" },
    item: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
    price: { type: "object", properties: { amount_minor: { type: "integer" }, currency: { type: "string" } } },
    delivery_date: { type: "string", description: "The promised delivery date, YYYY-MM-DD." },
    issued_at: { type: "string" },
    expires_at: { type: "string" },
    recorded_at: { type: "string" },
    demo: {
      type: "boolean",
      description: "True for a demo record: a promise for a demo item (its outcome still comes from a signed answer), or a record that the operator added without a shop signature.",
    },
    outcome: { type: ["string", "null"], enum: ["kept", "broken", "overdue_unknown", null] },
    outcome_source: {
      type: ["string", "null"],
      enum: ["signed_answer", "demo", "watchdog", null],
      description:
        "signed_answer: the shop's signed answer to a reservation set the outcome. demo: the operator set it. " +
        "watchdog: the delivery date passed and no answer proves the outcome (outcome overdue_unknown).",
    },
    delivery: {
      type: ["object", "null"],
      description: "The delivery that the shop reported and signed, or null. No buyer and no carrier confirms the date.",
      properties: {
        delivered_on: { type: "string", description: "The day of the delivery that the shop reported, YYYY-MM-DD." },
        result: { type: "string", enum: ["on_time", "late"], description: "delivered_on compared with delivery_date." },
        source: {
          type: "string",
          enum: ["shop", "demo-owner"],
          description: "shop: the shop reported the day. demo-owner: a visitor of the demo shop chose the day, which can be in the future.",
        },
        reported_at: { type: "string" },
      },
      required: ["delivered_on", "result", "source", "reported_at"],
    },
  },
};

const COUNTS_SCHEMA = {
  type: "object",
  properties: { count: { type: "integer" }, kept: { type: "integer" }, broken: { type: "integer" } },
  required: ["count", "kept", "broken"],
};

const DELIVERY_COUNTS = { on_time: { type: "integer" }, late: { type: "integer" } };
const DELIVERY_SCHEMA = {
  type: "object",
  description: "The deliveries that the shop reported. demo counts the demo records apart.",
  properties: { ...DELIVERY_COUNTS, demo: { type: "object", properties: DELIVERY_COUNTS, required: ["on_time", "late"] } },
  required: ["on_time", "late", "demo"],
};

const TOOL = {
  name: "get_shop_promises",
  title: "Promises of one shop",
  description:
    "Get the promises that one shop signed and that the Firm Offer comparison site recorded in its public ledger. " +
    "The answer has the number of signed promises that are not demo data, how many the shop kept or broke, and the 50 latest promises, newest first. " +
    "A promise has the item, the price, the promised delivery date and the times when the offer started and ended. " +
    "It has no buyer data. kept and broken come from the shop's signed answer to a reservation: a reservation in the offer time " +
    "is kept, a signed refusal in the offer time is broken. They are about the stock. " +
    "delivery counts the deliveries that the shop reported with its signature: on_time or late against the promised date. " +
    "The shop reports this date, and no buyer or carrier confirms it. A late delivery does not change kept. " +
    "overdue counts the signed promises that the ledger watchdog marked: their delivery date passed in every time zone " +
    "and they had no outcome and no reported delivery (delivery date passed, outcome not reported). The watchdog marks them when it runs, " +
    "so a promise can wait for its mark. It is not a broken promise, and a later signed answer of the shop replaces it. " +
    "watchdog.last_run_at is the time of the last watchdog run that ended without an error, or null. " +
    "demo counts the demo records (promises for a demo item, and records that the operator added), apart from the others.",
  inputSchema: {
    type: "object",
    properties: {
      shop: {
        type: "string",
        description: "The shop origin: scheme and host, no path. Example: https://voltaudio-shop.pages.dev",
      },
    },
    required: ["shop"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      shop: { type: "string" },
      count: { type: "integer" },
      kept: { type: "integer" },
      broken: { type: "integer" },
      overdue: { type: "integer" },
      demo: COUNTS_SCHEMA,
      delivery: DELIVERY_SCHEMA,
      watchdog: {
        type: "object",
        properties: { last_run_at: { type: ["string", "null"], description: "The time of the last watchdog run that ended without an error, or null." } },
        required: ["last_run_at"],
      },
      promises: { type: "array", items: PROMISE_SCHEMA },
    },
    required: ["shop", "count", "kept", "broken", "overdue", "demo", "delivery", "watchdog", "promises"],
  },
  annotations: { title: "Promises of one shop", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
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

function rpcError(id, code, message, status = 200) {
  return reply(status, { jsonrpc: "2.0", id, error: { code, message } });
}

function toolText(isError, text, structuredContent) {
  return { content: [{ type: "text", text }], ...(structuredContent ? { structuredContent } : {}), isError };
}

async function callTool(id, params, env, seen) {
  if (!isPlainObject(params) || typeof params.name !== "string") {
    return rpcError(id, -32602, "tools/call needs params.name.");
  }
  if (params.name !== TOOL.name) return rpcError(id, -32602, `Unknown tool: ${params.name}.`);
  const args = isPlainObject(params.arguments) ? params.arguments : {};
  // An argument error goes back as a tool result with isError: true, so that the model can correct the call.
  const answer = typeof args.shop === "string" ? await shopPromises(env, args.shop) : null;
  if (!answer) {
    seen.reason = "bad_shop_argument";
    return rpcResult(id, toolText(true, "shop must be an origin, such as https://voltaudio-shop.pages.dev, without a path."));
  }
  return rpcResult(id, toolText(false, JSON.stringify(answer), answer));
}

async function handleMessage(message, env, seen) {
  const { id, method, params } = message;
  switch (method) {
    case "initialize": {
      const asked = isPlainObject(params) ? params.protocolVersion : undefined;
      const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: [TOOL] });
    case "tools/call":
      return callTool(id, params, env, seen);
    default:
      return rpcError(id, -32601, `Method not found: ${method}.`);
  }
}

async function handlePost(request, env, seen) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) return reply(415, { error: "unsupported_media_type" });
  const version = request.headers.get("MCP-Protocol-Version");
  seen.version = version === null ? null : shortName(version);
  if (version !== null && !PROTOCOL_VERSIONS.includes(version)) {
    return rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${version}.`, 400);
  }
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) {
    return reply(413, { error: "payload_too_large" });
  }
  const text = await readLimited(request.body, MAX_BODY_BYTES);
  if (text === null) return reply(413, { error: "payload_too_large" });

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "Parse error.", 400);
  }
  // A JSON-RPC batch (an array) is not part of MCP since 2025-06-18. This server accepts one message per POST.
  if (!isPlainObject(message) || message.jsonrpc !== "2.0") {
    return rpcError(null, -32600, "Send one JSON-RPC 2.0 message per request.", 400);
  }
  if (typeof message.method === "string") seen.method = shortName(message.method);
  // MCP does not allow a null id. A message with a method and an id null is not a notification.
  if ("id" in message && message.id === null && typeof message.method === "string") {
    return rpcError(null, -32600, "The id of a request must not be null.", 400);
  }
  const isRequest = typeof message.method === "string" && (typeof message.id === "string" || Number.isInteger(message.id));
  if (!isRequest) {
    // A notification (a method without an id) or a response from the client needs no answer.
    if (typeof message.method === "string" || "result" in message || "error" in message) {
      return new Response(null, { status: 202, headers: CORS });
    }
    return rpcError(null, -32600, "Invalid request.", 400);
  }
  return handleMessage(message, env, seen);
}

/**
 * Handle OPTIONS and POST on MCP_PATH. GET and DELETE get 405.
 *
 * :param request: The incoming request.
 * :param env: The Worker environment with DB.
 * :returns: The reply.
 */
export async function handleMcp(request, env) {
  try {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method === "POST") {
      const seen = { method: null, version: null };
      const response = await handlePost(request, env, seen);
      await logRpc("mcp", seen, response);
      return response;
    }
    return new Response(null, { status: 405, headers: { ...CORS, Allow: "POST, OPTIONS" } });
  } catch (error) {
    log("mcp_error", { method: request.method, message: String(error?.message ?? error) });
    return rpcError(null, -32603, "The ledger is not available.", 503);
  }
}
