import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { createUsageScanner, parseCostMicros } from "../../worker/src/sse-usage.js";
import { LlmClient } from "../../vendor/agentic-web/skills/agentify-website/runtime/llm.js";

const encoder = new TextEncoder();

function sse(objects, { eol = "\n", done = true } = {}) {
  const lines = objects.map((object) => `data: ${JSON.stringify(object)}${eol}${eol}`);
  if (done) lines.push(`data: [DONE]${eol}${eol}`);
  return lines.join("");
}

function scan(chunks) {
  const scanner = createUsageScanner();
  for (const chunk of chunks) scanner.push(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
  return scanner.finish();
}

const contentChunk = (text) => ({ choices: [{ index: 0, delta: { content: text } }] });
const usageChunk = (usage) => ({ choices: [], usage });
const otariUsage = {
  completion_tokens: 309,
  prompt_tokens: 3263,
  total_tokens: 3572,
  estimated_cost: 0.00048675700000000004,
  cost_usd: "0.000487",
  pricing_source: "deployment",
  tool_cost_usd: "0.000000",
};

test("parseCostMicros reads a decimal string in millionths of a dollar", () => {
  assert.equal(parseCostMicros("0.000487"), 487);
  assert.equal(parseCostMicros("20"), 20_000_000);
  assert.equal(parseCostMicros("1.5"), 1_500_000);
  assert.equal(parseCostMicros("0.0000005"), 1);
  assert.equal(parseCostMicros("0.0000004"), 0);
  assert.equal(parseCostMicros("0.000000"), 0);
});

test("parseCostMicros reads a number", () => {
  assert.equal(parseCostMicros(0.00048675700000000004), 487);
  assert.equal(parseCostMicros(20), 20_000_000);
});

test("parseCostMicros returns null for a value that is not a cost", () => {
  for (const value of [null, undefined, "", "abc", "-1", -1, "1e3", Number.NaN, Infinity, {}, "0.1.2"]) {
    assert.equal(parseCostMicros(value), null, `value ${String(value)}`);
  }
});

test("scanner reads cost_usd from the usage chunk of an Otari stream", () => {
  const result = scan([sse([contentChunk("Hello"), contentChunk(" there"), usageChunk(otariUsage)])]);
  assert.deepEqual(result, { costMicros: 487, sawUsage: true });
});

test("scanner uses estimated_cost when cost_usd is missing", () => {
  const { cost_usd, ...usage } = otariUsage;
  const result = scan([sse([contentChunk("x"), usageChunk(usage)])]);
  assert.deepEqual(result, { costMicros: 487, sawUsage: true });
});

test("scanner reports usage without a cost as sawUsage with a null cost", () => {
  const result = scan([sse([usageChunk({ prompt_tokens: 3, completion_tokens: 1 })])]);
  assert.deepEqual(result, { costMicros: null, sawUsage: true });
});

test("scanner returns no usage for a stream without a usage chunk", () => {
  const result = scan([sse([contentChunk("a"), contentChunk("b")])]);
  assert.deepEqual(result, { costMicros: null, sawUsage: false });
});

test("scanner uses the last usage chunk when the stream has more than one", () => {
  const result = scan([sse([usageChunk({ cost_usd: "0.000100" }), usageChunk({ cost_usd: "0.000250" })])]);
  assert.equal(result.costMicros, 250);
});

test("scanner gives the cost before the end of the stream, after the full usage line", () => {
  const scanner = createUsageScanner();
  const line = `data: ${JSON.stringify(usageChunk(otariUsage))}`;
  scanner.push(encoder.encode(line));
  assert.equal(scanner.cost(), null);
  scanner.push(encoder.encode("\n"));
  assert.equal(scanner.cost(), 487);
});

test("scanner reads CRLF line ends", () => {
  const result = scan([sse([contentChunk("a"), usageChunk(otariUsage)], { eol: "\r\n" })]);
  assert.equal(result.costMicros, 487);
});

test("scanner reads a last line that has no line end", () => {
  const text = `data: ${JSON.stringify(contentChunk("a"))}\n\ndata: ${JSON.stringify(usageChunk(otariUsage))}`;
  assert.equal(scan([text]).costMicros, 487);
});

test("scanner ignores a data line that is not JSON", () => {
  const text = `data: {not json\n\n${sse([usageChunk(otariUsage)])}`;
  assert.equal(scan([text]).costMicros, 487);
});

test("scanner gives the same result for every split of the byte stream", async () => {
  const usage = fc.record({
    cost_usd: fc.integer({ min: 0, max: 99_999_999 }).map((micros) => (micros / 1e6).toFixed(6)),
  });
  const content = fc.string({ unit: "grapheme", maxLength: 20 }).map(contentChunk);
  const stream = fc.record({
    before: fc.array(content, { maxLength: 4 }),
    usage,
    after: fc.array(content, { maxLength: 2 }),
    eol: fc.constantFrom("\n", "\r\n"),
  });
  await fc.assert(
    fc.property(stream, fc.array(fc.nat(), { maxLength: 12 }), ({ before, usage, after, eol }, cuts) => {
      const bytes = encoder.encode(sse([...before, usageChunk(usage), ...after], { eol }));
      const whole = scan([bytes]);
      const points = [...new Set(cuts.map((cut) => cut % (bytes.length + 1)))].sort((a, b) => a - b);
      const pieces = [];
      let start = 0;
      for (const point of points) {
        pieces.push(bytes.slice(start, point));
        start = point;
      }
      pieces.push(bytes.slice(start));
      const split = scan(pieces);
      assert.deepEqual(split, whole);
      assert.equal(whole.costMicros, parseCostMicros(usage.cost_usd));
    }),
  );
});

function replyOf(chunks) {
  const scanner = createUsageScanner();
  for (const chunk of chunks) scanner.push(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
  scanner.finish();
  return scanner.reply();
}

const finishChunk = (reason) => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });

test("reply gives the finish reason, the token counts and the text length of a full answer", () => {
  const usage = { ...otariUsage, completion_tokens_details: { reasoning_tokens: 145, text_tokens: 164 } };
  const chunks = [{ id: "chatcmpl-1", ...contentChunk("Hello") }, contentChunk(" there"), finishChunk("stop"), usageChunk(usage)];
  assert.deepEqual(replyOf([sse(chunks)]), {
    id: "chatcmpl-1",
    finishReason: "stop",
    completionTokens: 309,
    reasoningTokens: 145,
    contentChars: 11,
    toolCalls: 0,
    done: true,
    streamError: false,
  });
});

test("reply shows a stream that ends before the finish reason", () => {
  assert.deepEqual(replyOf([sse([contentChunk("Which city should it")], { done: false })]), {
    id: null,
    finishReason: null,
    completionTokens: null,
    reasoningTokens: null,
    contentChars: 20,
    toolCalls: 0,
    done: false,
    streamError: false,
  });
});

test("reply counts each tool call one time", () => {
  const piece = (index, fn, id) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index, ...(id ? { id } : {}), function: fn }] } }] });
  const reply = replyOf([
    sse([
      piece(0, { name: "website_find_items", arguments: "" }, "call_a"),
      piece(0, { arguments: '{"query":' }),
      piece(0, { arguments: '"Halo H3"}' }),
      piece(1, { name: "website_get_offer", arguments: "{}" }, "call_b"),
      finishChunk("tool_calls"),
    ]),
  ]);
  assert.equal(reply.toolCalls, 2);
  assert.equal(reply.finishReason, "tool_calls");
});

test("reply shows an error object inside the stream, without its text", () => {
  const reply = replyOf([sse([contentChunk("Which"), { error: { message: "secret detail" } }])]);
  assert.equal(reply.streamError, true);
  assert.equal(JSON.stringify(reply).includes("secret detail"), false);
});

test("reply shows an SSE event of the type error", () => {
  const text = `${sse([contentChunk("Which")], { done: false })}event: error\ndata: {"message":"secret detail"}\n\n`;
  assert.equal(replyOf([text]).streamError, true);
});

test("reply shows an error object in a last line that has no line end", () => {
  assert.equal(replyOf(['data: {"error":{"message":"secret detail"}}']).streamError, true);
});

test("reply ignores fields of the wrong type", () => {
  const reply = replyOf([
    sse([
      { id: 5, choices: [{ index: 0, delta: { content: 7, tool_calls: "no" }, finish_reason: 5 }] },
      null,
      { choices: [null], usage: { completion_tokens: "many", completion_tokens_details: "none" } },
      { choices: "no", id: 5 },
      { choices: [{ delta: { tool_calls: [null, { function: null }] } }] },
      { choices: [{ delta: null }] },
    ]),
  ]);
  assert.equal(reply.id, null);
  assert.equal(reply.finishReason, null);
  assert.equal(reply.contentChars, 0);
  assert.equal(reply.toolCalls, 0);
  assert.equal(reply.completionTokens, null);
  assert.equal(reply.reasoningTokens, null);
});

test("reply takes the id and the finish reason only when they are short words without spaces", () => {
  for (const value of ["Which city should it", "x".repeat(101), "", "a\nb"]) {
    const reply = replyOf([sse([{ id: value, choices: [{ index: 0, delta: {}, finish_reason: value }] }])]);
    assert.deepEqual([reply.id, reply.finishReason], [null, null], JSON.stringify(value));
  }
});

test("reply agrees with the runtime for a stream that closes at any byte", async () => {
  const client = new LlmClient({ baseUrl: "http://127.0.0.1", publisherFunded: true });
  const call = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "website_find_items", arguments: "{}" } }] } }] };
  const chunks = [contentChunk("Which “city” 🎧"), contentChunk(" should it"), call, finishChunk("stop"), usageChunk(otariUsage)];
  for (const eol of ["\n", "\r\n"]) {
    const bytes = encoder.encode(sse(chunks, { eol }));
    for (let end = 0; end <= bytes.length; end += 1) {
      const cut = bytes.slice(0, end);
      const seen = await client._readSse(new Response(cut));
      const reply = replyOf([cut]);
      assert.deepEqual(
        [reply.contentChars, reply.finishReason, reply.toolCalls],
        [seen.content.length, seen.finishReason, seen.toolCalls.length],
        `the stream closes at byte ${end} of ${bytes.length}`,
      );
    }
  }
});

test("reply is the same for every split of the byte stream", async () => {
  const texts = fc.array(fc.string({ unit: "grapheme", maxLength: 20 }), { maxLength: 5 });
  await fc.assert(
    fc.property(texts, fc.constantFrom("stop", "length"), fc.constantFrom("\n", "\r\n"), fc.array(fc.nat(), { maxLength: 12 }), (parts, reason, eol, cuts) => {
      const bytes = encoder.encode(sse([...parts.map(contentChunk), finishChunk(reason), usageChunk(otariUsage)], { eol }));
      const points = [...new Set(cuts.map((cut) => cut % (bytes.length + 1)))].sort((a, b) => a - b);
      const pieces = [...points, bytes.length].map((end, i) => bytes.slice(points[i - 1] ?? 0, end));
      const reply = replyOf(pieces);
      assert.equal(reply.contentChars, parts.join("").length);
      assert.equal(reply.finishReason, reason);
      assert.equal(reply.completionTokens, 309);
      assert.equal(reply.done, true);
    }),
  );
});
