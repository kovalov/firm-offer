// The MCP server of the promise ledger: /mcp (Task 24, step 1).
//
// An MCP client, such as an agent in a chat app, has three tools. None of them changes data:
// - get_shop_promises gives the same record as GET /ledger/promises?shop=.
// - verify_offer checks a signed offer that the client already has, with the steps of
//   OFFER.md, section 6. It gets the shop's key as the ledger does (shopKeys in ledger.js),
//   with the same limits, and records nothing. It never reads an offer from an address. One
//   visitor can cause only some key requests in a minute and in a day (shared/write-limit.js).
//   A shop with a stored key needs no request, so its offers have no such limit.
// - list_shops gives the shops that the comparison site asks (shop-list.js).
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
import { KEY_PATH, isSignatureText, shopKeys, shopPromises } from "./ledger.js";
import { contractFields } from "./offer-fields.js";
import { listedShops } from "./shop-list.js";
import { deliveryBeforeOffer, verifyEnvelope } from "../../shared/offer.js";
import { TOO_MANY_REQUESTS, countWrite } from "../../shared/write-limit.js";

export const MCP_PATH = "/mcp";

// The first version is the one that the server sends when it does not know the client's version.
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18"];
const MAX_BODY_BYTES = 8 * 1024;
const SERVER_INFO = { name: "firm-offer-ledger", title: "Firm Offer promise ledger", version: "1.1.0" };
const INSTRUCTIONS =
  "Check the signed offers of shops and read the public ledger of Firm Offer. list_shops gives the shops, " +
  "verify_offer checks one signed offer, get_shop_promises gives the record of one shop. Shops sign promises of stock, price and delivery date, " +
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

const PROMISES_TOOL = {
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
    "watchdog.waiting counts the signed promises of this shop whose delivery date passed and that wait for the mark. " +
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
        properties: {
          last_run_at: { type: ["string", "null"], description: "The time of the last watchdog run that ended without an error, or null." },
          waiting: { type: "integer", description: "The number of signed promises of this shop whose delivery date passed in every time zone, without an outcome, a reported delivery or a mark of the watchdog." },
        },
        required: ["last_run_at", "waiting"],
      },
      promises: { type: "array", items: PROMISE_SCHEMA },
    },
    required: ["shop", "count", "kept", "broken", "overdue", "demo", "delivery", "watchdog", "promises"],
  },
  annotations: { title: "Promises of one shop", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

// The fields of a checked offer that the tool returns. It leaves out other fields that a shop signed.
const OFFER_FIELDS = ["kind", "ref", "shop", "item", "price", "city", "delivery_date", "issued_at", "expires_at", "alternative", "set", "terms"];

const REASON_TEXTS = {
  offer_not_found: "There is no offer: the shop answered that it did not find it.",
  bad_signature: "The signature does not match the offer, or the signed text is not a valid offer. Do not use its data.",
  key_unavailable: "The public key of the shop is not available, so nobody can check the signature now.",
  wrong_shop: "The offer does not name the expected shop, or it names no https shop origin.",
  not_yet_valid: "The signature is correct, but the shop signed the offer with a time in the future. It is not a promise yet.",
  delivery_before_offer: "The signature is correct, but the promised delivery date is before the day of the offer, so the promise cannot be true.",
  expired: "The signature is correct, but the offer time ended. Ask the shop for a new offer.",
};

const ITEM_SCHEMA = { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] };

const VERIFY_TOOL = {
  name: "verify_offer",
  title: "Check a signed offer",
  description:
    "Check one signed shop offer with code, before a buyer relies on it. Give the full envelope { statement, signature, kid } " +
    "without a change, as the shop returned it (list_shops gives the address where a shop returns its offers). " +
    "The tool gets the shop's public key, checks the Ed25519 signature, the fields, the shop and the offer time. " +
    "state is confirmed (the shop signed this item, price, city and delivery date, and the offer is valid now), " +
    "out_of_stock (the shop signed that it has no stock) or unconfirmed (reason says why). " +
    "Use only the data in offer: it is the signed data. It is null when the signature is not correct. " +
    "Also give shop, the origin that the buyer wants to buy from. Without it, the tool uses the shop that the offer names, " +
    "and a correct signature then proves only which site signed the offer, not that this site is honest. " +
    "listed_shop is true for a shop that the Firm Offer comparison site asks. " +
    "The tool records nothing and reserves nothing. " +
    "One visitor can check only some offers in a minute and in a day. Over this limit the tool gives an error with the seconds to wait.",
  inputSchema: {
    type: "object",
    properties: {
      offer: {
        type: "object",
        description: "The signed envelope, exactly as the shop returned it.",
        properties: {
          statement: { type: "object", description: "The signed statement, with all its fields." },
          signature: { type: "string", description: "The Ed25519 signature, base64url." },
          kid: { type: "string", description: "The name of the shop's key." },
        },
        required: ["statement", "signature", "kid"],
      },
      shop: {
        type: "string",
        description: "Optional. The expected shop origin: scheme and host, no path. Example: https://voltaudio-shop.pages.dev",
      },
    },
    required: ["offer"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      state: { type: "string", enum: ["confirmed", "out_of_stock", "unconfirmed"] },
      reason: { type: ["string", "null"], enum: [...Object.keys(REASON_TEXTS), null] },
      reason_text: { type: ["string", "null"] },
      signature_valid: { type: "boolean", description: "True when the shop signed this offer. Also true for an expired offer, for an offer with a time in the future and for a delivery date before the day of the offer." },
      shop: { type: ["string", "null"], description: "The shop origin whose key the check needs." },
      listed_shop: { type: "boolean", description: "True when the Firm Offer comparison site asks this shop." },
      key_source: {
        type: ["string", "null"],
        enum: ["shop_site", "stored_copy", null],
        description: "shop_site: the key came from the shop's own origin now. stored_copy: this server keeps a copy of the shop's public key. null: no key.",
      },
      checked_at: { type: "string" },
      offer: {
        type: ["object", "null"],
        description: "The signed data, or null when the signature is not correct.",
        properties: {
          kind: { type: "string", enum: ["offer", "out_of_stock"] },
          ref: { type: "string" },
          shop: { type: "string" },
          item: ITEM_SCHEMA,
          price: {
            type: ["object", "null"],
            description: "amount_minor is in the minor unit of the currency, such as cents.",
            properties: { amount_minor: { type: "integer" }, currency: { type: "string" } },
          },
          city: { type: "string" },
          delivery_date: { type: ["string", "null"], description: "YYYY-MM-DD." },
          issued_at: { type: "string" },
          expires_at: { type: "string" },
          alternative: { ...ITEM_SCHEMA, type: ["object", "null"] },
          set: { type: "string" },
          terms: { type: "string" },
        },
      },
    },
    required: ["state", "reason", "reason_text", "signature_valid", "shop", "listed_shop", "key_source", "checked_at", "offer"],
  },
  // The key request can go to any shop site.
  annotations: { title: "Check a signed offer", readOnlyHint: true, idempotentHint: true, openWorldHint: true },
};

const SHOPS_TOOL = {
  name: "list_shops",
  title: "Shops of the comparison site",
  description:
    "List the shops that the Firm Offer comparison site asks. They are demo shops of this project, not real stores. " +
    "Each shop has its name and its origin, for the argument shop of the other tools. " +
    "signs_offers tells if the shop signs its offers. A shop with signs_offers false makes no promise that code can check. " +
    "For a signing shop, key_url is the address of its public key, and offer_url is the address of a signed offer: " +
    "replace {ref} with the offer code. The list is not a rating: get_shop_promises gives the record of a shop.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      shops: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            origin: { type: "string" },
            signs_offers: { type: "boolean" },
            key_url: { type: ["string", "null"] },
            offer_url: { type: ["string", "null"], description: "The address of a signed offer, with {ref} in place of the offer code." },
          },
          required: ["name", "origin", "signs_offers", "key_url", "offer_url"],
        },
      },
    },
    required: ["shops"],
  },
  annotations: { title: "Shops of the comparison site", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

const BAD_SHOP = {
  reason: "bad_shop_argument",
  text: "shop must be an origin, such as https://voltaudio-shop.pages.dev, without a path.",
};
const BAD_OFFER = {
  reason: "bad_offer_argument",
  text:
    "offer must be the signed envelope that the shop returned: an object with statement, signature and kid. " +
    "This tool does not open links. If you have an offer link, get the JSON at that address first and send it here.",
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

// Each tool gets the arguments, env and the request. It returns { answer }, or { reason, text } for
// an argument that is not correct or a visitor over a limit. reason goes to the log, and text goes to the model.

async function getShopPromises(args, env) {
  const answer = typeof args.shop === "string" ? await shopPromises(env, args.shop) : null;
  return answer ? { answer } : BAD_SHOP;
}

/**
 * Return the envelope of the argument offer, or null. Some models send an object as a JSON text.
 */
function envelopeIn(value) {
  let envelope = value;
  if (typeof value === "string") {
    try {
      envelope = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(envelope)) return null;
  return isPlainObject(envelope.statement) || envelope.found === false ? envelope : null;
}

function isOrigin(value) {
  return typeof value === "string" && URL.canParse(value) && new URL(value).origin === value;
}

async function verifyOffer(args, env, request) {
  const envelope = envelopeIn(args.offer);
  if (!envelope) return BAD_OFFER;
  if (args.shop !== undefined && !isOrigin(args.shop)) return BAD_SHOP;

  // As in OFFER.md, section 6: the key comes from the expected shop. Without an expected
  // shop, it comes from the shop that the statement names.
  const named = envelope.statement?.shop;
  const shop = args.shop ?? (typeof named === "string" ? named : null);
  const now = new Date();
  let keySource = null;
  const result = (state, reason, statement) => ({
    answer: {
      state,
      reason,
      reason_text: reason === null ? null : REASON_TEXTS[reason],
      signature_valid: statement !== null,
      shop,
      listed_shop: listedShops(env).some((listed) => listed.origin === shop),
      key_source: keySource,
      checked_at: now.toISOString(),
      offer: statement && contractFields(statement, OFFER_FIELDS),
    },
  });

  if (envelope.found === false) return result("unconfirmed", "offer_not_found", null);
  // These checks need no key, so an envelope without a signature sends no request.
  if (typeof envelope.kid !== "string" || !isSignatureText(envelope.signature)) return result("unconfirmed", "bad_signature", null);
  const found = shop === null ? { allowed: false } : await shopKeys(shop, env, () => countWrite(env, request, "verify-keys", now));
  if (typeof found.wait === "number") {
    return { reason: TOO_MANY_REQUESTS, text: `Too many offers to check from your network. Try again in ${found.wait} seconds.` };
  }
  if (!found.allowed) return result("unconfirmed", "wrong_shop", null);
  if (!found.keys) return result("unconfirmed", "key_unavailable", null);
  keySource = found.pinned ? "stored_copy" : "shop_site";

  const checked = await verifyEnvelope(envelope, { keys: found.keys, expectedShop: shop, now });
  // verifyEnvelope checks the times last, so such an offer passed every other check.
  const timeOnly = checked.reason === "expired" || checked.reason === "not_yet_valid";
  if (checked.state === "unconfirmed") return result("unconfirmed", checked.reason, timeOnly ? envelope.statement : null);
  if (deliveryBeforeOffer(checked.statement)) return result("unconfirmed", "delivery_before_offer", checked.statement);
  return result(checked.state, null, checked.statement);
}

function listShops(args, env) {
  const shops = listedShops(env).map((shop) => ({
    ...shop,
    key_url: shop.signs_offers ? `${shop.origin}${KEY_PATH}` : null,
    offer_url: shop.signs_offers ? `${shop.origin}/api/offers/{ref}` : null,
  }));
  return { answer: { shops } };
}

const TOOLS = [PROMISES_TOOL, VERIFY_TOOL, SHOPS_TOOL];
const TOOL_CALLS = new Map([
  [PROMISES_TOOL.name, getShopPromises],
  [VERIFY_TOOL.name, verifyOffer],
  [SHOPS_TOOL.name, listShops],
]);

async function callTool(id, params, env, seen, request) {
  if (!isPlainObject(params) || typeof params.name !== "string") {
    return rpcError(id, -32602, "tools/call needs params.name.");
  }
  const call = TOOL_CALLS.get(params.name);
  if (!call) return rpcError(id, -32602, `Unknown tool: ${params.name}.`);
  const { answer, reason, text } = await call(isPlainObject(params.arguments) ? params.arguments : {}, env, request);
  // An argument error or a limit goes back as a tool result with isError: true, so that the model can correct or repeat the call.
  if (!answer) {
    seen.reason = reason;
    return rpcResult(id, toolText(true, text));
  }
  return rpcResult(id, toolText(false, JSON.stringify(answer), answer));
}

async function handleMessage(message, env, seen, request) {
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
      return rpcResult(id, { tools: TOOLS });
    case "tools/call":
      return callTool(id, params, env, seen, request);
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
  return handleMessage(message, env, seen, request);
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
