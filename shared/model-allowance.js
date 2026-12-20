// The messages that the model proxy sends when the free allowance of this site is used up.
// This module runs in the Worker (worker/src/proxy.js) and on the comparison page.
//
// The proxy sends such a message as a normal assistant reply with HTTP 200, not as an HTTP
// error. The contest check counts 402, 408, 429 and 5xx from the router as "down". So the
// page cannot see the limit in the HTTP status: it compares the text of an agent with these
// messages. The text must be the whole message. Text from a shop's agent that only contains
// a message does not count.

export const ALLOWANCE_MESSAGES = Object.freeze({
  // The visitor used DAILY_CALLS_PER_VISITOR calls today.
  dailyLimit: "Today's free model allowance on this site is used up. To continue, add your own key in ⚙ AI model settings.",
  // The site reached SPEND_CAP_USD, or its own key has no allowance left.
  spendCap: "The free model allowance of this site is used up. To continue, add your own key in ⚙ AI model settings.",
});

// The "model" field of such a reply. No model wrote the text, so the reply does not name one.
export const ALLOWANCE_MODEL = "firm-offer/free-allowance-notice";

const MESSAGES = new Set(Object.values(ALLOWANCE_MESSAGES));

/**
 * Return true when the output of the contest check quotes a message or names ALLOWANCE_MODEL.
 * scripts/live-check.mjs uses it. The check can cut a long quote, so the start is enough.
 */
export function quotesAllowance(output) {
  return [ALLOWANCE_MODEL, ...[...MESSAGES].map((message) => message.slice(0, 40))].some((mark) => output.includes(mark));
}

/** Return true when this text is one of the messages, and nothing else. */
export function isAllowanceMessage(text) {
  return typeof text === "string" && MESSAGES.has(text.trim());
}
