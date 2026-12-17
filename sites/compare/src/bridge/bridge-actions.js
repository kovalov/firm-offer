// The action that the Firm Offer site shares with other agent sites through its action
// bridge. The bridge loads this module in a hidden frame on this origin, which has no page.
// get_shop_promises reads the public promise ledger, which any visitor can read, so every
// site can call it ("*"). It writes nothing. No agent of this site has it as a tool: the
// page records promises only from its own button, after the buyer confirms.
import { readShopPromises } from "../ledger-api.js";

export function registerActions(actions) {
  actions.register({
    name: "get_shop_promises",
    description:
      "Read the promises of one shop in the public Firm Offer ledger. " +
      "Give the origin of the shop, such as https://voltaudio-shop.pages.dev. " +
      "Returns count, kept, broken, demo and the latest promises with item, price, delivery_date, issued_at and expires_at. " +
      "When demo is true, the kept and broken outcomes are demo data. " +
      "Changes nothing.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: {
      type: "object",
      properties: {
        shop_origin: {
          type: "string",
          maxLength: 200,
          description: "The origin of the shop: scheme and host, with no path.",
        },
      },
      required: ["shop_origin"],
      additionalProperties: false,
    },
    execute: async (args) => readShopPromises(args?.shop_origin),
  });
}
