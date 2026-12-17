// The actions that a signing shop shares with other agent sites through its action bridge.
// The bridge loads this module in a hidden frame on this origin, which has no page.
// The three offer actions read only. They return the catalog and signed offers, which any
// visitor can get, so every site can call them ("*").
// reserve_offer is a write. The bridge runs it only in a window of this shop that the
// Firm Offer page opens, and only for that page (reserve-window.js).
import { offerActions } from "../offer-actions.js";
import { reserveAction } from "./reserve-window.js";

export function registerActions(actions) {
  for (const definition of offerActions({ availability: "bridge", callerOrigins: ["*"] })) {
    actions.register(definition);
  }
  actions.register(reserveAction());
}
