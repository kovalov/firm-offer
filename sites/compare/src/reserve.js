// Reserve a confirmed offer in the shop's own window (Task 7).
//
// The Reserve button of a confirmed row calls the write action reserve_offer of the
// shop's bridge. The runtime runs a write only in a top-level window on the shop's
// origin (runtime/action-transport.js, serveActionBridge), so the page opens the shop's
// bridge page in a popup. The buyer confirms or cancels in that window. The page gets
// back only the reservation id or a reason. No agent and no model takes part.
//
// The runtime chat normally asks with its own card before a partner window opens
// (setActionWindowPrompt in runtime/ui.js). That card would add a second click and keep
// the chat status on "Waiting for…" after the reservation. This page has no write action
// that an agent can call, so the page sets its own prompt: it opens the window at once,
// in the click on Reserve, and only for the window that the click asked for.

import { ActionBridgeClient, setActionWindowPrompt } from "./runtime/action-transport.js";

const BRIDGE_PATH = "/bridge/action-bridge.html";
const WINDOW_FEATURES = "popup,width=700,height=650";

// The bridge address that the current click on Reserve may open. Null at other times.
let expectedWindow = null;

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
    return Promise.resolve(popup);
  });
}

/**
 * Reserve the offer with this ref at this shop. Call it in the click handler, without
 * an await before it, so the browser lets the page open the window.
 *
 * Return { reserved: true, reservation_id }, { ok: false, reason } from the shop, or
 * { ok: false, reason: "popup_blocked" | "window_closed" | "failed" } from the page.
 */
export async function reserveOffer(shop, ref) {
  const url = new URL(BRIDGE_PATH, shop.origin).href;
  const client = new ActionBridgeClient(url, shop.name);
  expectedWindow = url;
  // connect(true) calls the window prompt at once, still inside the click.
  const connecting = client.connect(true);
  expectedWindow = null;
  try {
    await connecting;
    const result = await client.request("execute", {
      name: "reserve_offer",
      args: { ref },
      requestId: crypto.randomUUID(),
      slyData: {},
    });
    if (result?.reserved === true && typeof result.reservation_id === "string") return result;
    if (result?.ok === false && typeof result.reason === "string") return { ok: false, reason: result.reason };
    return { ok: false, reason: "failed" };
  } catch (error) {
    const message = String(error?.message ?? error);
    if (message === "popup_blocked") return { ok: false, reason: "popup_blocked" };
    if (/closed/i.test(message)) return { ok: false, reason: "window_closed" };
    console.warn("The reservation failed", error);
    return { ok: false, reason: "failed" };
  } finally {
    client.dispose();
  }
}
