// The notice under the request form when the model service of this site cannot go on.
//
// When the daily allowance of the visitor or the spend cap of the site is used up, or the
// Otari key of the site has no credit, the model proxy answers with a normal assistant
// message (shared/model-allowance.js). The HTTP status is 200, so this module finds the
// message by its text in the "agent_result" trace event of any agent: the main agent, the
// explainer or a shop's agent. The text of the agent must be the whole message.
//
// For the agents of this project the proxy can answer with a fixed script instead. Then the
// answers have SCRIPT_NOTICE, and this module shows that sentence: the request did not stop, but
// the buyer must know that no model answered.
//
// The proxy answers 413 when the conversation is too long. The runtime writes its message
// into the "model_call" trace event. A visitor who uses their own key gets the same notice
// for a 429 or 413 of their own provider. Then the text is the runtime's message about that
// provider.
//
// The runtime shows each message in the chat. A buyer who uses the form may not look at the
// chat, so this module shows the same message under the form. The message goes in as text,
// never as HTML. Other errors, such as a 502 for one shop, do not show the notice: the table
// already shows that shop as not confirmed, and the other rows can still be confirmed.
// The notice shows the last refusal of the current message. A new message and a click on
// "New chat" hide it.

import { SCRIPT_NOTICE, isAllowanceMessage, splitScriptNotice } from "./shared/model-allowance.js";

// The HTTP statuses of a refusal that stops every request of the buyer.
const NOTICE_STATUSES = new Set([413, 429]);

/** The message that this trace event gives for the buyer, or null. */
function refusalText(detail) {
  if (detail?.kind === "agent_result") {
    if (isAllowanceMessage(detail.text)) return detail.text.trim();
    // Only an agent of this page can say that the script answered.
    return detail.origin === location.host && splitScriptNotice(detail.text).scripted ? SCRIPT_NOTICE : null;
  }
  // Only a call that the router answered with an HTTP error has httpStatus.
  if (detail?.kind !== "model_call" || detail.phase !== "end" || detail.status !== "error") return null;
  return NOTICE_STATUSES.has(detail.httpStatus) && detail.error ? String(detail.error) : null;
}

/**
 * Show the refusals of the model router in this element.
 *
 * :param trace: The runtime trace from boot(). It sends an "event" for each trace event.
 * :param element: The element of the notice. It starts hidden.
 * :param newChat: The "New chat" button of the runtime chat, or null.
 */
export function installModelNotice(trace, element, newChat) {
  const hide = () => {
    element.hidden = true;
    element.textContent = "";
  };
  newChat?.addEventListener("click", hide);
  trace.addEventListener("event", (event) => {
    const detail = event.detail;
    if (detail?.kind === "run" && detail.phase === "start") {
      hide();
      return;
    }
    const text = refusalText(detail);
    if (text === null) return;
    // Show the element first, so that a screen reader announces the new alert text.
    element.hidden = false;
    element.textContent = text;
  });
}
