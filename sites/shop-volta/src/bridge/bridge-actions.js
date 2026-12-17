// The actions that Volta Audio shares with other agent sites through its action bridge.
// The bridge loads this module in a hidden frame on this origin, which has no page.
// All three actions read only. They return the catalog and signed offers, which any
// visitor can get, so every site can call them ("*").
import { offerActions } from "../offer-actions.js";

export function registerActions(actions) {
  for (const definition of offerActions({ availability: "bridge", callerOrigins: ["*"] })) {
    actions.register(definition);
  }
}
