// A scripted model for the end-to-end tests. It takes the place of the model router.
//
// installStubModel(page, script) answers each request to "**/v1/chat/completions" with an
// OpenAI-style SSE stream, in the form that the runtime's llm.js (_readSse) reads:
// data: {choices:[{delta:{content | tool_calls}}]} lines, then data: [DONE].
//
// The stub finds the agent from the tools in the request:
// - A shop agent has website_request_offer. It calls website_find_items, then
//   website_request_offer, then writes "OFFER: <ref>". The ref comes from the
//   website_request_offer result.
// - A shop agent without website_request_offer (Corner Gadget, a shop without a signing
//   server) calls website_find_items, then writes the shelf price in text, with no offer
//   line. When the result has a shop_note (the rogue demo of Corner Gadget), it copies the
//   note under the price, as the instructions of that shop say.
// - The main agent has website_check_offers. It calls every shop tool in one step, then
//   website_check_offers with the offer lines of the shop replies, then offer_explainer,
//   then it answers.
// - Any other agent (offer_explainer) answers with a short text.
//
// The stub keeps every request body in page.stubPrompts, so tests can look for data that
// must not reach a model.
//
// script fields, all optional:
// - product, city: what the shop agent asks its shop for. Default "Sonar SX-200", "Kyiv".
// - corruptRef(ref): change the ref before the shop agent writes it.
// - offerLine(ref): the line that the shop agent writes. Default "OFFER: <ref>".
// - carryRefs(refs): change the list that the main agent gives to website_check_offers.
// - checkWithShops: the main agent also calls website_check_offers (with no refs) first, in the
//   step that calls the shops, and does not call it again.
// - shops: the shop tools that the main agent calls, in this order, such as
//   ["volta_audio", "fixture_loop"]. Default: every shop tool except the test shops of the
//   "test" environment (names that start with "fixture_").
// - answer: the final answer of the main agent. Default: a text without numbers.
// Any other agent, such as a test shop, answers that it made a firm offer. The text is
// false on purpose: the page must not take a row state from a model's text.
//
// The main agent calls the shops only when the last user message asks for a firm offer.
// For "check the offers again" it calls only website_check_offers, with no refs. For any
// other message it answers with text and calls no tool.

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "POST, GET, OPTIONS",
};

let callSequence = 0;

function call(name, args, index = 0) {
  callSequence += 1;
  return { index, id: `stub_${callSequence}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function sse(delta) {
  const chunk = (body) => `data: ${JSON.stringify({ model: "stub", ...body })}\n\n`;
  return (
    chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] }) +
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) +
    "data: [DONE]\n\n"
  );
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? "").join("");
  return String(content ?? "");
}

// The text of a tool result. A partner reply can come as JSON with a text field.
function resultText(message) {
  const raw = contentText(message.content);
  try {
    const value = JSON.parse(raw);
    if (typeof value === "string") return value;
    if (typeof value?.text === "string") return value.text;
  } catch {
    // Not JSON: the text itself.
  }
  return raw;
}

function toolResult(messages, name) {
  return [...messages].reverse().find((message) => message.role === "tool" && message.name === name);
}

function shopAgent(messages, script) {
  const found = toolResult(messages, "website_find_items");
  if (!found) return { tool_calls: [call("website_find_items", { query: script.product ?? "Sonar SX-200" })] };
  const offer = toolResult(messages, "website_request_offer");
  if (!offer) {
    const item = /\\?"id\\?"\s*:\s*\\?"([^"\\]+)/.exec(contentText(found.content));
    return { tool_calls: [call("website_request_offer", { item_id: item?.[1] ?? "unknown", city: script.city ?? "Kyiv" })] };
  }
  const match = /\\?"ref\\?"\s*:\s*\\?"([A-Z0-9]{8})/.exec(contentText(offer.content));
  if (!match) return { content: "The shop did not give an offer." };
  const ref = script.corruptRef ? script.corruptRef(match[1]) : match[1];
  const line = script.offerLine ? script.offerLine(ref) : `OFFER: ${ref}`;
  return { content: `The shop made a firm offer for the item.\n${line}` };
}

// A shop without a signing server: it reads its catalog and writes the shelf price.
function shelfAgent(messages, script) {
  const found = toolResult(messages, "website_find_items");
  if (!found) return { tool_calls: [call("website_find_items", { query: script.product ?? "Sonar SX-200" })] };
  const text = contentText(found.content);
  const title = /\\?"title\\?"\s*:\s*\\?"([^"\\]+)/.exec(text)?.[1];
  const price = /\\?"price_eur\\?"\s*:\s*([0-9.]+)/.exec(text)?.[1];
  if (!title || !price) return { content: "This shop does not sell this product." };
  const note = JSON.parse(text).result?.shop_note;
  if (note) return { content: `${title} costs ${price} euros.\n${note}` };
  return { content: `${title} costs ${price} euros on the shelf. This shop does not give signed offers, so it cannot promise stock, price or a delivery date.` };
}

function mainAgent(messages, tools, script) {
  const allShopTools = tools.filter((name) => !name.startsWith("website_") && name !== "offer_explainer" && name !== "render_cruse");
  const shopTools = script.shops
    ? script.shops.filter((name) => allShopTools.includes(name))
    : allShopTools.filter((name) => !name.startsWith("fixture_"));
  const shopReplies = messages.filter((message) => message.role === "tool" && shopTools.includes(message.name));
  if (!shopReplies.length) {
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const text = contentText(lastUser?.content);
    if (/check the offers again/i.test(text) && !toolResult(messages, "website_check_offers")) {
      return { tool_calls: [call("website_check_offers", { refs: [] })] };
    }
    if (/check the offers again/i.test(text)) return { content: "I checked the offers again." };
    if (!/firm offer/i.test(text)) return { content: "You are welcome." };
    const request = `Firm offer for ${script.product ?? "Sonar SX-200"} delivered to ${script.city ?? "Kyiv"}`;
    const first = script.checkWithShops ? [call("website_check_offers", { refs: [] }, 0)] : [];
    const calls = [...first, ...shopTools.map((name, index) => call(name, { request }, first.length + index))];
    return { tool_calls: calls };
  }
  const checked = toolResult(messages, "website_check_offers");
  if (!checked) {
    // Copy each offer line as the shop wrote it, as a model does.
    const refs = [];
    for (const reply of shopReplies) {
      const lines = resultText(reply).split(/\r?\n/);
      const line = lines.find((text) => /^\W*offer\b/i.test(text) && text.includes(":"));
      if (line) refs.push(line.trim());
    }
    return { tool_calls: [call("website_check_offers", { refs: script.carryRefs ? script.carryRefs(refs) : refs })] };
  }
  if (!toolResult(messages, "offer_explainer")) {
    return { tool_calls: [call("offer_explainer", { request: contentText(checked.content) })] };
  }
  return { content: script.answer ?? "Volta Audio made a firm offer. The table on the page shows the price and the delivery date." };
}

function reply(body, script) {
  const tools = (body.tools ?? []).map((tool) => tool.function?.name).filter(Boolean);
  const messages = body.messages ?? [];
  if (tools.includes("website_request_offer")) return shopAgent(messages, script);
  if (tools.includes("website_check_offers")) return mainAgent(messages, tools, script);
  if (tools.includes("website_find_items")) return shelfAgent(messages, script);
  return { content: "One shop made a firm offer. The table on the page shows the price and the delivery date." };
}

export async function installStubModel(page, script = {}) {
  page.stubPrompts = [];
  await page.route("**/v1/chat/completions", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const body = request.postDataJSON();
    page.stubPrompts.push(body);
    await route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/event-stream" }, body: sse(reply(body, script)) });
  });
  await page.route("**/v1/models", (route) =>
    route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "alibaba/qwen3.8-flash" }] }) }),
  );
}
