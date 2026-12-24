// The notices that stop a text with a maximum price or a needed-by date before it goes out.
//
// The text of the product field and of the chat goes to the AI model, and an agent can send it
// to the shops. The private fields of the form do not. So the page checks each text of the
// buyer first (shared/private-limits.js). When the text has a limit, the page sends nothing,
// says where the limit belongs, and keeps the text as the buyer wrote it.
//
// The check covers the product field and the chat box. The runtime can also draw a form in the chat
// when a model writes one. The agents of this site do not use such forms, and nothing checks them.
//
// The check can be wrong, so the buyer decides: a second try with the same text sends it. A
// double click or a held Enter key is not a decision, so a try right after another one does not
// count.
// The notice hides when the buyer changes the text, starts a new chat or sends a message.

import { limitInText } from "./shared/private-limits.js";

// The shortest time between two tries, in milliseconds, that makes the second one a decision.
const DECISION_MS = 800;

const FIELD = { price: '"Maximum price, EUR"', date: '"Needed by"', both: '"Maximum price, EUR" and "Needed by"' };
const NAME = { price: "a maximum price", date: "a date", both: "a maximum price and a date" };

function formText(limit) {
  return `The product text seems to have ${NAME[limit]}. This text goes to the AI model, and the shops can get it too. `
    + `Use the private ${limit === "both" ? "fields" : "field"} ${FIELD[limit]} and remove the ${limit === "both" ? "limits" : "limit"} from the product. `
    + 'To send the text as it is, click "Find firm offers" again.';
}

function chatText(limit) {
  return `Your message seems to have ${NAME[limit]}. The message goes to the AI model, and the shops can get it too. `
    + `The page does not apply a limit from the chat. Use the form with the private ${limit === "both" ? "fields" : "field"} ${FIELD[limit]}. `
    + "To send the message as it is, send it again.";
}

/** One notice element. stops(text) returns true when the text must not go out now. */
function installNotice(element, wording) {
  // The text that the notice is about. The same text again is the buyer's decision to send it.
  let warned = null;
  let lastTry = 0;
  const hide = () => {
    warned = null;
    element.hidden = true;
    element.textContent = "";
  };
  const stops = (text) => {
    const quick = Date.now() - lastTry < DECISION_MS;
    lastTry = Date.now();
    const limit = text === warned && !quick ? null : limitInText(text);
    if (!limit) {
      // The text goes out now. Guidance for a running request starts no run that hides the notice.
      hide();
      return false;
    }
    warned = text;
    // Show the element first, so that a screen reader announces the new alert text.
    element.hidden = false;
    element.textContent = wording(limit);
    element.scrollIntoView({ block: "nearest" });
    return true;
  };
  return { stops, hide };
}

/**
 * Install both notices. Return stopsProduct(text), which the form calls before it sends.
 *
 * :param trace: The runtime trace from boot(). The start of a run hides the notices.
 * :param form: The request form.
 * :param formElement: The notice under the form. It starts hidden.
 * :param chatElement: The notice at the chat. It starts hidden.
 * :param isPageMessage: Tells whether the page wrote this chat text itself. The page checked the
 *   product of such a message in the form, so the chat does not check it again.
 */
export function installLimitNotices({ trace, form, formElement, chatElement, isPageMessage }) {
  const product = installNotice(formElement, formText);
  const chat = installNotice(chatElement, chatText);
  const input = document.querySelector("#ns-input");
  const send = document.querySelector("#ns-send");

  form.elements.product.addEventListener("input", product.hide);
  input?.addEventListener("input", chat.hide);
  document.querySelector("#ns-newchat")?.addEventListener("click", chat.hide);
  trace.addEventListener("event", ({ detail }) => {
    if (detail?.kind !== "run" || detail.phase !== "start") return;
    product.hide();
    chat.hide();
  });

  const guard = (event) => {
    const text = input.value.trim();
    if (isPageMessage(text) || !chat.stops(text)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // The runtime has its own listeners on these two elements. A capture listener on the document
  // runs before them. "Send" and "Update" (guidance for a running request) both send the text.
  document.addEventListener("click", (event) => {
    if (send && event.target instanceof Node && send.contains(event.target)) guard(event);
  }, true);
  document.addEventListener("keydown", (event) => {
    // The Enter that confirms Japanese, Chinese or Korean input sends nothing (runtime/enter-key.js).
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    if (event.repeat && event.target instanceof Node && [input, send, form].some((element) => element?.contains(event.target))) {
      // A held Enter key is one try, not two.
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.target === input) {
      guard(event);
    }
  }, true);

  return product.stops;
}
