// The notice under the request form when the model proxy of this site refuses a call.
//
// The model proxy answers 429 with a text/plain message for the buyer when the daily
// allowance of the visitor is used up, when the spend cap of the site is reached, or when
// the Otari key of the site has no credit. It answers 413 when the conversation is too
// long. The runtime shows that message in the chat and writes it into the "model_call"
// trace event. A buyer who uses the form may not look at the chat, so this module shows
// the same message under the form. The message goes in as text, never as HTML.
//
// A visitor who uses their own key in the settings gets the same notice for a 429 or 413
// of their own provider. Then the text is the runtime's message about that provider.
// Other errors, such as a 502 for one shop, do not show the notice: the table already
// shows that shop as not confirmed, and the other rows can still be confirmed.
// The notice shows the last refusal of the current message. A new message and a click on
// "New chat" hide it.

// The HTTP statuses of a refusal that stops every request of the buyer.
const NOTICE_STATUSES = new Set([413, 429]);

/**
 * Show the refusals of the model proxy in this element.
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
    // Only a call that the router answered with an HTTP error has httpStatus.
    if (detail?.kind !== "model_call" || detail.phase !== "end" || detail.status !== "error") return;
    if (!NOTICE_STATUSES.has(detail.httpStatus) || !detail.error) return;
    // Show the element first, so that a screen reader announces the new alert text.
    element.hidden = false;
    element.textContent = String(detail.error);
  });
}
