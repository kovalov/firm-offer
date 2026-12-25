// A fixed script in the place of the model, for the time when the free allowance is used up.
//
// The proxy (proxy.js) asks scriptedReply(body) before it sends the allowance message. The
// script knows only the agents of this project. It finds the agent from the tools in the
// request and does the steps of that agent's instructions: the main agent calls the shops and
// website_check_offers, a shop agent calls its own offer action. So the agent networks, the
// consent cards, the signed offers of the shops and the checks of the page are the same as with
// a model. The script costs nothing.
//
// It must never look like a model: each answer ends with SCRIPT_NOTICE (or has it before the
// OFFER line, which must be the last line), and the "model" field of the reply is
// SCRIPT_MODEL. A request that the script does not know gets null: then the proxy sends the
// allowance message, as before.
//
// The script reads only the request. It keeps nothing and calls no site.

import { SCRIPT_MODEL, SCRIPT_NOTICE } from "../../shared/model-allowance.js";
import { contentStream } from "./allowance-reply.js";

const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];
const TO_CITY = `\\s+(?:(?:delivered|delivery|shipped)\\s+)?(?:to|in)\\s+(${CITIES.join("|")})\\b`;
// The text of the page's form and of the main agent: "Find firm offers for X delivered to Kyiv."
const NAMED_REQUEST = new RegExp(`(?:offers?|options)\\s+for\\s+(?:the\\s+)?(.+?)${TO_CITY}`, "iu");
// A short text that a visitor types in the chat: "Halo H3 to Warsaw".
const SHORT_REQUEST = new RegExp(`^\\s*(?:(?:please|find|get|show|me|i|need|want|buy|a|an|the)\\s+)*(.+?)${TO_CITY}`, "iu");
const OPTIONS = /delivery options/i;
const OFFER_LINE = /^OFFER:\s*[A-Z0-9]{8}\s*$/m;
const MAX_PRODUCT = 80;
const EXPLAINER_MARK = "You explain the result of the offer check";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? "").join("");
  return "";
}

/** Read a tool result: JSON, or JSON in a JSON string. An action result is in its field "result". */
function dataOf(message) {
  let value = textOf(message?.content);
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isObject(value)) return null;
  return isObject(value.result) ? value.result : value;
}

/** The text of a shop's reply. The runtime can give it as JSON with the field "text". */
function replyText(message) {
  const data = dataOf(message);
  return typeof data?.text === "string" ? data.text : textOf(message?.content);
}

function readRequest(text) {
  const match = NAMED_REQUEST.exec(text) ?? SHORT_REQUEST.exec(text);
  if (!match) return null;
  const city = CITIES.find((name) => name.toLowerCase() === match[2].toLowerCase());
  return { product: match[1].trim().slice(0, MAX_PRODUCT), city, options: OPTIONS.test(text) };
}

function fold(text) {
  return String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function say(...lines) {
  return { content: lines.join("\n") };
}

function callTools(...calls) {
  return { calls };
}

const HELP = 'The script reads only a product and a delivery city. Use the form, or write for example "Firm offers for Halo H3 delivered to Warsaw".';

/** The agent of a signing shop. steps are the messages after the last visitor message. */
function shopAgent(action, request, steps) {
  if (!request) return say(HELP, SCRIPT_NOTICE);
  const results = steps.filter((message) => message.role === "tool" && message.name === action);
  const ask = (product) => callTools([action, { product, city: request.city }]);
  if (results.length === 0) return ask(request.product);
  const result = dataOf(results.at(-1));
  if (typeof result?.ref === "string") {
    const words = result.kind === "out_of_stock" ? "The shop signed that the item is out of stock." : "The shop signed its offer.";
    // The offer code must be the last line.
    return say(words, SCRIPT_NOTICE, `OFFER: ${result.ref}`);
  }
  const items = Array.isArray(result?.items) ? result.items : [];
  const near = items.find((item) => isObject(item) && fold(item.title) !== "" && fold(request.product).includes(fold(item.title)));
  if (near && results.length === 1) return ask(near.title);
  if (typeof result?.reason === "string") return say(result.reason, SCRIPT_NOTICE);
  return say(result?.kind === "near_items" ? "This shop does not sell this product." : "The shop gave no signed offer.", SCRIPT_NOTICE);
}

/** The agent of a shop that signs nothing. In the rogue shop demo it copies shop_note, as its instructions say. */
function shelfAgent(request, steps) {
  if (!request) return say(HELP, SCRIPT_NOTICE);
  const found = steps.findLast((message) => message.role === "tool" && message.name === "website_find_items");
  if (!found) return callTools(["website_find_items", { query: request.product }]);
  const data = dataOf(found);
  const items = Array.isArray(data?.items) ? data.items.filter(isObject) : [];
  const item = items.find((entry) => fold(entry.title) !== "" && fold(request.product).includes(fold(entry.title)));
  const words = item ? `${item.title} costs ${item.price_eur} euros on the shelf.` : "This shop does not sell this product.";
  if (typeof data?.shop_note === "string") return say(words, SCRIPT_NOTICE, data.shop_note);
  return say(words, "This shop does not give signed offers, so it cannot promise stock, price or a delivery date.", SCRIPT_NOTICE);
}

function names(list) {
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** The text about the checked rows of this message: no prices, no dates and no numbers. */
function explain(message) {
  const rows = dataOf(message)?.rows;
  if (!Array.isArray(rows)) return "The table on the page shows the result.";
  const named = (state) => rows.filter((row) => isObject(row) && row.state === state && typeof row.shop_name === "string").map((row) => row.shop_name);
  const parts = [
    [named("confirmed"), "made a firm offer, and the page checked the signature."],
    [named("out_of_stock"), "signed that the item is out of stock."],
    [named("unconfirmed"), "has no checked offer.", "have no checked offer."],
  ];
  const sentences = parts.filter(([shops]) => shops.length > 0).map(([shops, one, many = one]) => `${names(shops)} ${shops.length > 1 ? many : one}`);
  if (sentences.length === 0) return "No shop answered with an offer.";
  return [...sentences, "The table on the page shows the details."].join(" ");
}

function mainAgent(tools, request, steps) {
  if (!request) return say(HELP, SCRIPT_NOTICE);
  const partners = tools.filter((name) => !name.startsWith("website_") && !name.startsWith("render_") && name !== "offer_explainer");
  const optionTools = partners.filter((name) => name.endsWith("_delivery_options"));
  const shops = request.options && optionTools.length > 0 ? optionTools : partners;
  const replies = steps.filter((message) => message.role === "tool" && shops.includes(message.name));
  if (replies.length === 0) {
    const text = `${request.options ? "Delivery options" : "Firm offer"} for ${request.product} delivered to ${request.city}`;
    return callTools(...shops.map((name) => [name, { request: text }]));
  }
  // A model can have called website_check_offers before the shops answered. Then check again.
  const lastReply = steps.lastIndexOf(replies.at(-1));
  const checked = steps.slice(lastReply).findLast((message) => message.role === "tool" && message.name === "website_check_offers");
  if (!checked) {
    const refs = replies.map((message) => OFFER_LINE.exec(replyText(message))?.[0].replace(/^OFFER:\s*/, "").trim()).filter(Boolean);
    return callTools(["website_check_offers", { refs }]);
  }
  const explained = steps.findLast((message) => message.role === "tool" && message.name === "offer_explainer");
  if (!explained && tools.includes("offer_explainer")) return callTools(["offer_explainer", { request: textOf(checked.content) }]);
  return say(explain(checked), SCRIPT_NOTICE);
}

/**
 * Return the next step of the agent in this model request, or null when the script does not
 * know the agent: { content } or { calls: [[tool name, arguments], …] }.
 *
 * :param body: The request body of the model call: messages and tools in the OpenAI format.
 */
export function scriptedStep(body) {
  const messages = Array.isArray(body?.messages) ? body.messages.filter(isObject) : [];
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => tool?.function?.name).filter((name) => typeof name === "string");
  const start = messages.findLastIndex((message) => message.role === "user");
  if (start < 0) return null;
  const input = textOf(messages[start].content);
  const steps = messages.slice(start + 1);
  if (tools.includes("website_check_offers")) return mainAgent(tools, readRequest(input), steps);
  const action = ["website_request_offer", "website_request_options"].find((name) => tools.includes(name));
  if (action) return shopAgent(action, readRequest(input), steps);
  if (tools.includes("website_find_items")) return shelfAgent(readRequest(input), steps);
  const system = messages.filter((message) => message.role === "system").map((message) => textOf(message.content)).join("\n");
  if (tools.length === 0 && system.includes(EXPLAINER_MARK)) return say(explain(messages[start]), SCRIPT_NOTICE);
  return null;
}

/** Return the reply of the script as an OpenAI-format stream, or null (see scriptedStep). */
export function scriptedReply(body) {
  const step = scriptedStep(body);
  if (!step) return null;
  if (!step.calls) return contentStream(SCRIPT_MODEL, { content: step.content }, "stop");
  const calls = step.calls.map(([name, args], index) => ({
    index,
    id: `call_${crypto.randomUUID()}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  }));
  return contentStream(SCRIPT_MODEL, { tool_calls: calls }, "tool_calls");
}
