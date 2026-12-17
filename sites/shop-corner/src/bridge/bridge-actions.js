// The action that Corner Gadget shares with other agent sites through its action bridge.
// find_items reads only the public catalog, so every site can call it ("*").
import { cornerActions } from "../corner-actions.js";

export function registerActions(actions) {
  for (const definition of cornerActions({ availability: "bridge", callerOrigins: ["*"] })) {
    actions.register(definition);
  }
}
