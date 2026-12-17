// The actions of the Volta Audio page. They become website_* tools of volta_assistant.
import { offerActions } from "./offer-actions.js";

export function registerActions(actions) {
  for (const definition of offerActions()) actions.register(definition);
}
