// The actions of a signing shop's page. They become website_* tools of the shop's agent.
import { offerActions } from "./offer-actions.js";

export function registerActions(actions) {
  for (const definition of offerActions()) actions.register(definition);
}
