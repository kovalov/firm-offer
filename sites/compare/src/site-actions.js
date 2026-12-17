// The actions of the Firm Offer page. They become website_* tools of the page's agents.
// check_offers runs on this page only. The page reads each signed offer from its shop and
// checks it. The model gets the state of each shop, but no price and no date.
import { runOfferCheck } from "./offer-check.js";

export function registerActions(actions) {
  actions.register({
    name: "check_offers",
    description:
      "Check the firm offers of the shops. Give every offer code from the shop replies. " +
      "The page reads each signed offer from its shop and checks the signature. " +
      "Returns one row for each shop with shop_name, link, state and reason. " +
      "State is \"confirmed\", \"unconfirmed\" or \"out_of_stock\". " +
      "Returns no prices and no dates. Changes nothing.",
    effect: "read",
    availability: "local-only",
    inputSchema: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          maxItems: 8,
          items: { type: "string", maxLength: 64 },
          description: "The offer codes from the shop replies, as the shops wrote them. An empty list is correct when no shop gave a code.",
        },
      },
      additionalProperties: false,
    },
    execute: async (args) => runOfferCheck(Array.isArray(args?.refs) ? args.refs : []),
  });
}
