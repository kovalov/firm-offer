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

// When the allowance is used up, a fixed script can still run the agents of this project
// (worker/src/scripted-reply.js). Each answer of the script has this sentence, so that nobody
// takes it for an answer of a model.
export const SCRIPT_NOTICE = "No AI model answered: the free model allowance is used up, so a fixed script ran the agents. The signatures and the checks are real. To use a model, add your own key in ⚙ AI model settings.";
export const SCRIPT_MODEL = "firm-offer/fixed-script";
// The answer of the script to a message without a product and a city.
export const SCRIPT_HELP = 'The script reads only a product and a delivery city. Use the form, or write for example "Firm offers for Halo H3 delivered to Warsaw".';

const MESSAGES = new Set(Object.values(ALLOWANCE_MESSAGES));

/**
 * Return true when the output of the contest check shows that no model answered: it quotes a
 * message or the notice of the script, or names ALLOWANCE_MODEL or SCRIPT_MODEL.
 * scripts/live-check.mjs uses it. The check can cut a long quote, so the start is enough.
 */
export function quotesAllowance(output) {
  return [ALLOWANCE_MODEL, SCRIPT_MODEL, ...[...MESSAGES, SCRIPT_NOTICE].map((message) => message.slice(0, 40))].some((mark) => output.includes(mark));
}

/** Split an answer into its text and the notice of the script: { text, scripted }. */
export function splitScriptNotice(answer) {
  const text = String(answer ?? "");
  if (!text.includes(SCRIPT_NOTICE)) return { text, scripted: false };
  return { text: text.replace(SCRIPT_NOTICE, "").trim(), scripted: true };
}

/**
 * Return true when this answer is the help text of the script with its notice, and nothing else.
 * A model can repeat the notice, for example because the buyer wrote it in the chat. So the
 * notice alone does not show who wrote the other text.
 */
export function isScriptHelp(answer) {
  return typeof answer === "string" && answer.trim() === `${SCRIPT_HELP}\n${SCRIPT_NOTICE}`;
}

/** Return true when this text is one of the messages, and nothing else. */
export function isAllowanceMessage(text) {
  return typeof text === "string" && MESSAGES.has(text.trim());
}
