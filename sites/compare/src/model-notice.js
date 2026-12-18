// The notice under the request form when the model router refuses a call.
//
// The model proxy of this site answers with an HTTP error and a text/plain message for the
// buyer when the daily allowance of the visitor is used up, when the spend cap of the site
// is reached, or when the Otari key of the site has no credit. The runtime shows that
// message in the chat and writes it into the "model_call" trace event. A buyer who uses
// the form may not look at the chat, so this module shows the same message under the
// form. The message goes in as text, never as HTML.
//
// The notice shows the last refusal of the current message. A new message hides it.

/**
 * Show the refusals of the model router in this element.
 *
 * :param trace: The runtime trace from boot(). It sends an "event" for each trace event.
 * :param element: The element of the notice. It starts hidden.
 */
export function installModelNotice(trace, element) {
  trace.addEventListener("event", (event) => {
    const detail = event.detail;
    if (detail?.kind === "run" && detail.phase === "start") {
      element.hidden = true;
      element.textContent = "";
      return;
    }
    // Only a call that the router answered with an HTTP error has httpStatus. A network
    // error or a stopped call does not show a notice here.
    if (detail?.kind !== "model_call" || detail.phase !== "end" || detail.status !== "error") return;
    if (!(detail.httpStatus >= 400) || !detail.error) return;
    element.textContent = String(detail.error);
    element.hidden = false;
  });
}
