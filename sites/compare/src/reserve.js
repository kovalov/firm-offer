// Reserve a confirmed offer in the shop's own window (Task 7).
//
// The Reserve button of a confirmed row calls the write action reserve_offer of the
// shop's bridge. The runtime runs a write only in a top-level window on the shop's
// origin (runtime/action-transport.js, serveActionBridge), so the page opens the shop's
// bridge page in a popup. The buyer confirms or cancels in that window. The page gets
// back the reservation id or a reason, and the shop's signed answer when the shop gave one
// (the ledger sets the stock outcome from it). No agent and no model takes part.
//
// The runtime chat normally asks with its own card before a partner window opens
// (setActionWindowPrompt in runtime/ui.js). That card would add a second click and keep
// the chat status on "Waiting for…" after the reservation. This page has no write action
// that an agent can call, so the page sets its own prompt: it opens the window at once,
// in the click on Reserve, and only for the window that the click asked for. The prompt
// also refuses the runtime's other use of it: when a partner's bridge cannot load in a
// hidden frame, the runtime asks for a window to read the partner's action list. The
// shops of this page load in a frame.
//
// The runtime watches a write window for a close only after the bridge in it answers.
// So the page watches the window itself from the moment it opens. A buyer who closes the
// window early then gets the Reserve button back at once, not after the runtime's
// 2-minute wait. The runtime ends a write that takes more than 3 minutes and closes the
// window: the row then shows "failed".

import { ActionBridgeClient, setActionWindowPrompt } from "./runtime/action-transport.js";

const BRIDGE_PATH = "/bridge/action-bridge.html";
const WINDOW_FEATURES = "popup,width=700,height=650";

// The bridge address that the current click on Reserve may open. Null at other times.
let expectedWindow = null;
// The window that the prompt opened for the current click.
let openedWindow = null;
const CLOSE_WATCH_MS = 500;

/**
 * Replace the chat's window prompt. Call it after boot(), because mounting the chat sets
 * the runtime's own prompt.
 */
export function installReserveWindow() {
  setActionWindowPrompt(({ url }) => {
    if (url !== expectedWindow) {
      return Promise.reject(new Error("This page opens a shop window only from its Reserve button."));
    }
    expectedWindow = null;
    const popup = window.open(url, "_blank", WINDOW_FEATURES);
    if (!popup) return Promise.reject(new Error("popup_blocked"));
    openedWindow = popup;
    return Promise.resolve(popup);
  });
}

/**
 * Reserve the offer with this ref at this shop. Call it in the click handler, without
 * an await before it, so the browser lets the page open the window.
 *
 * Return { reserved: true, reservation_id, answer? }, { ok: false, reason, answer? } from the
 * shop, or { ok: false, reason: "popup_blocked" | "window_closed" | "failed" } from the page.
 * answer is the shop's signed answer envelope. A shop build without it gives no answer.
 */
export async function reserveOffer(shop, ref) {
  const url = new URL(BRIDGE_PATH, shop.origin).href;
  const client = new ActionBridgeClient(url, shop.name);
  expectedWindow = url;
  openedWindow = null;
  // connect(true) calls the window prompt at once, still inside the click.
  const connecting = client.connect(true);
  expectedWindow = null;
  const popup = openedWindow;
  openedWindow = null;
  // dispose() ends the handshake or the request with "Action bridge closed".
  const closeWatch = popup ? setInterval(() => { if (popup.closed) client.dispose(); }, CLOSE_WATCH_MS) : null;
  try {
    await connecting;
    const result = await client.request("execute", {
      name: "reserve_offer",
      args: { ref },
      requestId: crypto.randomUUID(),
      slyData: {},
    });
    const answer = result?.answer !== null && typeof result?.answer === "object" ? { answer: result.answer } : {};
    if (result?.reserved === true && typeof result.reservation_id === "string") {
      return { reserved: true, reservation_id: result.reservation_id, ...answer };
    }
    if (result?.ok === false && typeof result.reason === "string") return { ok: false, reason: result.reason, ...answer };
    return { ok: false, reason: "failed" };
  } catch (error) {
    const message = String(error?.message ?? error);
    if (message === "popup_blocked") return { ok: false, reason: "popup_blocked" };
    if (/closed/i.test(message)) return { ok: false, reason: "window_closed" };
    console.warn("The reservation failed", error);
    return { ok: false, reason: "failed" };
  } finally {
    clearInterval(closeWatch);
    client.dispose();
  }
}
