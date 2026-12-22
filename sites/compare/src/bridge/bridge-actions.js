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
      "Returns count, kept, broken and overdue of the signed promises that are not demo data, demo (the counts of the demo records: " +
      "promises for a demo item and records that the operator added) and the latest promises with item, price, delivery_date, issued_at, expires_at, demo, outcome and delivery. " +
      "kept and broken come from the shop's signed answer to a reservation. " +
      "delivery counts the deliveries that the shop reported, on_time or late against the promised date. The shop reports the date, and nobody else confirms it. " +
      "overdue counts the promises that the ledger watchdog marked: the delivery date passed and nobody reported the outcome. " +
      "overdue is not broken. " +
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
