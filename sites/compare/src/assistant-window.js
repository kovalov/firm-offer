// The window of the assistant at the bottom right of the page. On a phone it is a sheet at the
// bottom of the screen.
//
// The page itself is a search. The chat with its consent cards is in this window:
// - The "Ask" button opens it. Then it stays open until the visitor closes it.
// - A request from the form and each new consent card open it, because the page needs an
//   answer of the visitor. Such a window closes again when the results are on the page.
// - "Close" and the Escape key close it. The assistant goes on with its work.
// While the window is closed and a card waits, the button says so.

const STORAGE_KEY = "firm-offer:assistant";
const PHONE = "(max-width: 720px)";
const OPEN_CARD = ".ns-consent-actions";

function remember(open) {
  try {
    if (open) sessionStorage.setItem(STORAGE_KEY, "open");
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // The browser refused the storage: a reload then closes the window.
  }
}

function remembered() {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === "open";
  } catch {
    return false;
  }
}

/**
 * panel: the section of the assistant. button: the "Ask" button. closeButton: the button in the
 * panel. Return { show, settle, watch }.
 * - show(): open the window for the page, such as for a new request.
 * - settle(): the results are on the page. Close the window, unless the visitor opened it.
 * - watch(messages): open the window for each new consent card in this element.
 */
export function installAssistantWindow({ panel, button, closeButton }) {
  const label = button.querySelector("span");
  let byVisitor = false;
  let cards = 0;

  function draw(open) {
    panel.hidden = !open;
    button.hidden = open;
    button.setAttribute("aria-expanded", String(open));
    label.textContent = !open && cards > 0 ? "Answer the assistant" : "Ask";
  }

  function show() {
    if (panel.hidden) draw(true);
  }

  function open() {
    byVisitor = true;
    remember(true);
    draw(true);
    (panel.querySelector("#ns-input") ?? panel).focus({ preventScroll: true });
  }

  function close() {
    byVisitor = false;
    remember(false);
    draw(false);
    button.focus({ preventScroll: true });
  }

  function settle() {
    // A sheet on a phone covers the results, so it closes in any case.
    if (panel.hidden || (byVisitor && !matchMedia(PHONE).matches)) return;
    const focused = panel.contains(document.activeElement);
    draw(false);
    if (focused) button.focus({ preventScroll: true });
  }

  function watch(messages) {
    new MutationObserver(() => {
      const now = messages.querySelectorAll(OPEN_CARD).length;
      const more = now > cards;
      cards = now;
      if (more) show();
      draw(!panel.hidden);
    }).observe(messages, { childList: true, subtree: true });
  }

  button.addEventListener("click", open);
  closeButton.addEventListener("click", close);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) close();
  });

  // On a phone the button moves away while the visitor reads down, and comes back on the way up.
  let last = 0;
  addEventListener("scroll", () => {
    button.dataset.away = String(matchMedia(PHONE).matches && scrollY > last && scrollY > 80);
    last = scrollY;
  }, { passive: true });

  if (remembered() && !matchMedia(PHONE).matches) {
    byVisitor = true;
    draw(true);
  }

  return { show, settle, watch };
}
