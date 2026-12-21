// Read the model cost, and how the reply ended, from an OpenAI-format server-sent event
// (SSE) stream.
//
// The model router sends a chunk with "usage" near the end of the stream when the
// request has stream_options.include_usage = true. Otari puts the cost in
// usage.cost_usd as a decimal string, for example "0.000487", and an estimate in
// usage.estimated_cost as a number. Costs are kept in millionths of a US dollar
// (micro-USD) as integers, so that the sums have no floating-point error.

const MICROS_PER_USD = 1_000_000;
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
// The longest string from the stream that reply() returns.
const MAX_STRING = 100;

/**
 * Convert a cost in US dollars to micro-USD.
 *
 * :param value: A decimal string such as "0.000487", or a finite number that is 0 or more.
 * :returns: The cost in micro-USD, rounded half up at the seventh decimal place, or null
 *   when the value is not a cost.
 */
export function parseCostMicros(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * MICROS_PER_USD);
  }
  if (typeof value !== "string") return null;
  const match = DECIMAL.exec(value);
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(7, "0");
  const micros = Number(match[1]) * MICROS_PER_USD + Number(fraction.slice(0, 6));
  return fraction[6] >= "5" ? micros + 1 : micros;
}

function costOf(usage) {
  const fromCost = parseCostMicros(usage.cost_usd);
  return fromCost ?? parseCostMicros(usage.estimated_cost);
}

function shortString(value) {
  return typeof value === "string" && value ? value.slice(0, MAX_STRING) : null;
}

function tokenCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Make a scanner that reads the stream one chunk at a time.
 *
 * push(bytes) takes each Uint8Array chunk as it arrives. A chunk can end in the middle
 * of a line or of a UTF-8 character. finish() reads the last line and gives the result:
 * { costMicros, sawUsage }. costMicros is from the last usage chunk, or null.
 *
 * Call reply() after finish(). It tells how the reply ended, without the text of the reply:
 *   id                the id of the reply at the router, or null.
 *   finishReason      the last finish reason, such as "stop" or "length", or null.
 *   completionTokens  the tokens of the reply, or null.
 *   reasoningTokens   the part of completionTokens that the model used to think, or null.
 *   contentChars      the length of the text, as the runtime counts it (contentChars).
 *   toolCalls         the number of tool calls.
 *   done              true when the stream had the [DONE] line.
 *   streamError       true when the stream had an error object. The runtime ignores it.
 */
export function createUsageScanner() {
  const decoder = new TextDecoder();
  let buffer = "";
  let costMicros = null;
  let sawUsage = false;
  const reply = {
    id: null,
    finishReason: null,
    completionTokens: null,
    reasoningTokens: null,
    contentChars: 0,
    toolCalls: 0,
    done: false,
    streamError: false,
  };

  function readReply(event) {
    reply.id ??= shortString(event.id);
    if (event.error) reply.streamError = true;
    const choice = event.choices?.[0];
    reply.finishReason = shortString(choice?.finish_reason) ?? reply.finishReason;
    const { content, tool_calls: pieces } = choice?.delta ?? {};
    if (typeof content === "string") reply.contentChars += content.length;
    // Only the first piece of a tool call has the name of the function.
    if (Array.isArray(pieces)) reply.toolCalls += pieces.filter((piece) => piece?.function?.name).length;
  }

  function readLine(line) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") reply.done = true;
    if (!data || data === "[DONE]") return;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event === null || typeof event !== "object") return;
    readReply(event);
    if (typeof event.usage === "object" && event.usage !== null) {
      sawUsage = true;
      costMicros = costOf(event.usage);
      reply.completionTokens = tokenCount(event.usage.completion_tokens);
      reply.reasoningTokens = tokenCount(event.usage.completion_tokens_details?.reasoning_tokens);
    }
  }

  function readLines() {
    let end = buffer.indexOf("\n");
    while (end !== -1) {
      readLine(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf("\n");
    }
  }

  return {
    push(bytes) {
      buffer += decoder.decode(bytes, { stream: true });
      readLines();
    },
    finish() {
      buffer += decoder.decode();
      readLines();
      readLine(buffer);
      buffer = "";
      return { costMicros, sawUsage };
    },
    reply() {
      return { ...reply };
    },
  };
}
