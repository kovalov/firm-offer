// A scripted model for the end-to-end tests. It takes the place of the model router.
//
// installStubModel(page, script) answers each request to "**/v1/chat/completions" with an
// OpenAI-style SSE stream, in the form that the runtime's llm.js (_readSse) reads:
// data: {choices:[{delta:{content | tool_calls}}]} lines, then data: [DONE].
//
// The stub finds the agent from the tools in the request:
// - A shop agent has website_request_offer (round 1) or website_request_options (round 2, the
//   delivery options network of the shop). It calls that action
//   with the product and the city, then writes "OFFER: <ref>". The ref comes from the result.
//   When the result has items in place of a ref, it calls the action again with the title of the
//   first item.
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
// - optionsRef(ref, instructions): the same for the ref of website_request_options (round 2).
//   instructions is the system text of the shop agent, so a test can change one shop only.
// - offerLine(ref): the line that the shop agent writes. Default "OFFER: <ref>".
// - offerArgs: more arguments for website_request_offer, such as a price that the model made up.
// - shopReply(ref): the whole answer of the shop agent. ref is null when the shop gave no offer.
// - explanation: the answer of offer_explainer. Default: a text without numbers.
// - carryRefs(refs): change the list that the main agent gives to website_check_offers.
// - checkWithShops: the main agent also calls website_check_offers (with no refs) first, in the
//   step that calls the shops, and does not call it again.
// - shops: the shop tools that the main agent calls, in this order, such as
//   ["volta_audio", "fixture_loop"]. Default: every shop tool except the test shops of the
//   "test" environment (names that start with "fixture_").
// - answer: the final answer of the main agent. Default: a text without numbers.
// - followUp: the answer of the main agent to a message that asks no shop. Default: "You are welcome."
// - assistantOpen: false keeps the window of the assistant closed at the start.
// Any other agent, such as a test shop, answers that it made a firm offer. The text is
// false on purpose: the page must not take a row state from a model's text.
//
// Round 2: when the last user message asks for "delivery options", the main agent calls only
// the tools of Volta Audio and Northbeam Electronics, and a shop agent calls
// website_request_options in place of website_request_offer. The main agent looks only at the work after the last user
// message, so the shop replies of round 1 do not count in round 2.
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

// The messages after the last user message: the work of the current visitor message.
function sinceLastUser(messages) {
  const index = messages.map((message) => message.role).lastIndexOf("user");
  return index < 0 ? messages : messages.slice(index);
}

function lastUserText(messages) {
  return contentText([...messages].reverse().find((message) => message.role === "user")?.content);
}

function shopAgent(messages, tools, script) {
  // A request for delivery options uses website_request_options, when the shop has it.
  const options = /delivery options/i.test(lastUserText(messages)) && tools.includes("website_request_options");
  const action = options ? "website_request_options" : "website_request_offer";
  const offer = toolResult(messages, action);
  const ask = (product) => ({ tool_calls: [call(action, { product, city: script.city ?? "Kyiv", ...script.offerArgs })] });
  if (!offer) return ask(script.product ?? "Sonar SX-200");
  const title = /\\?"items\\?":\s*\[\s*\{.*?\\?"title\\?"\s*:\s*\\?"([^"\\]+)/s.exec(contentText(offer.content))?.[1];
  if (title && messages.filter((message) => message.role === "tool").length === 1) return ask(title);
  const match = /\\?"ref\\?"\s*:\s*\\?"([A-Z0-9]{8})/.exec(contentText(offer.content));
  if (script.shopReply) return { content: script.shopReply(match?.[1] ?? null) };
  if (!match) return { content: "The shop did not give an offer." };
  const changeRef = options ? script.optionsRef : script.corruptRef;
  const ref = changeRef ? changeRef(match[1], contentText(messages[0].content)) : match[1];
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

function mainAgent(allMessages, tools, script) {
  const messages = sinceLastUser(allMessages);
  const allShopTools = tools.filter((name) => !name.startsWith("website_") && name !== "offer_explainer" && name !== "render_cruse");
  // script.shops names the round 1 tools. A signing shop has another tool in round 2, with the
  // same first word, such as volta_audio and volta_delivery_options.
  const firstWord = (name) => (name.startsWith("fixture_") ? name : name.split("_")[0]);
  const shopTools = script.shops
    ? script.shops.flatMap((name) => allShopTools.filter((tool) => firstWord(tool) === firstWord(name)))
    : allShopTools.filter((name) => !name.startsWith("fixture_"));
  const shopReplies = messages.filter((message) => message.role === "tool" && shopTools.includes(message.name));
  if (!shopReplies.length) {
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const text = contentText(lastUser?.content);
    if (/check the offers again/i.test(text) && !toolResult(messages, "website_check_offers")) {
      return { tool_calls: [call("website_check_offers", { refs: [] })] };
    }
    if (/check the offers again/i.test(text)) return { content: "I checked the offers again." };
    if (/delivery options/i.test(text)) {
      // Round 2 asks only the two signing shops, as the instructions of the main agent say.
      const request = `Delivery options for ${script.product ?? "Sonar SX-200"} delivered to ${script.city ?? "Kyiv"}`;
      const signing = shopTools.filter((name) => ["volta", "northbeam"].includes(firstWord(name)));
      return { tool_calls: signing.map((name, index) => call(name, { request }, index)) };
    }
    if (!/firm offer/i.test(text)) return { content: script.followUp ?? "You are welcome." };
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
  if (tools.includes("website_request_offer") || tools.includes("website_request_options")) return shopAgent(messages, tools, script);
  if (tools.includes("website_check_offers")) return mainAgent(messages, tools, script);
  if (tools.includes("website_find_items")) return shelfAgent(messages, script);
  return { content: script.explanation ?? "One shop made a firm offer. The table on the page shows the price and the delivery date." };
}

export async function installStubModel(page, script = {}) {
  page.stubPrompts = [];
  // The visitor opened the window of the assistant (assistant-window.js), so a test can write in
  // the chat at once. On a phone the page ignores this. assistant.spec.js tests the closed window.
  if (script.assistantOpen !== false) await page.addInitScript(() => {
    if (window === top) sessionStorage.setItem("firm-offer:assistant", "open");
  });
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

/** Open the window of the assistant, as a visitor does who wants to write in the chat. */
export async function openAssistant(page) {
  const button = page.locator("#assistant-open");
  if (await button.isVisible()) await button.click();
  await page.locator("#ns-input").waitFor();
}
