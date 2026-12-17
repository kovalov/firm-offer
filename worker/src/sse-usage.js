// Read the model cost from an OpenAI-format server-sent event (SSE) stream.
//
// The model router sends a chunk with "usage" near the end of the stream when the
// request has stream_options.include_usage = true. Otari puts the cost in
// usage.cost_usd as a decimal string, for example "0.000487", and an estimate in
// usage.estimated_cost as a number. Costs are kept in millionths of a US dollar
// (micro-USD) as integers, so that the sums have no floating-point error.

const MICROS_PER_USD = 1_000_000;
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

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

/**
 * Make a scanner that reads the stream one chunk at a time.
 *
 * push(bytes) takes each Uint8Array chunk as it arrives. A chunk can end in the middle
 * of a line or of a UTF-8 character. finish() reads the last line and gives the result:
 * { costMicros, sawUsage }. costMicros is from the last usage chunk, or null.
 */
export function createUsageScanner() {
  const decoder = new TextDecoder();
  let buffer = "";
  let costMicros = null;
  let sawUsage = false;

  function readLine(line) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event && typeof event.usage === "object" && event.usage !== null) {
      sawUsage = true;
      costMicros = costOf(event.usage);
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
  };
}
