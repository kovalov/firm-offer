// The reply of the model proxy when the free allowance is used up: an assistant message as an
// OpenAI-format stream, in the form that the runtime's llm.js (_readSse) reads. The proxy
// accepts only requests with stream: true, so there is no JSON form of this reply.

import { ALLOWANCE_MODEL } from "../../shared/model-allowance.js";

/** Write the whole stream for this message. */
export function allowanceStream(message) {
  return contentStream(ALLOWANCE_MODEL, { content: message }, "stop");
}

/**
 * Write a whole stream without a model: the text or the tool calls of delta, the end of the
 * answer, a usage chunk with no tokens, and [DONE]. scripted-reply.js uses it too.
 */
export function contentStream(model, delta, finishReason) {
  const base = {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
  };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
    { ...base, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}
