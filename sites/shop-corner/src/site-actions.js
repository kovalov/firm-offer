// The actions of the Corner Gadget page. They become website_* tools of corner_assistant.
import { cornerActions } from "./corner-actions.js";

export function registerActions(actions) {
  for (const definition of cornerActions()) actions.register(definition);
}
