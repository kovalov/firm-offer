// The offer actions of a signing shop. The page (site-actions.js) and the action bridge
// (bridge/bridge-actions.js) register the same definitions, so one network fits both.
// Each action calls the shop's own server on the same origin. The server signs the offer.
// The actions read only: a request for an offer changes no stock.

import { SHOP_NAME } from "./shop-config.js";

const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];

function api(path) {
  return new URL(path, import.meta.url).href;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function findItems({ query }) {
  const response = await fetch(api(`/api/items?q=${encodeURIComponent(query)}`));
  if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
  const { items } = await response.json();
  return { items: items.map(({ id, title, price_eur }) => ({ id, title, price_eur })) };
}

async function requestOffer({ item_id, city }) {
  const response = await fetch(api("/api/offers"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item_id, city }),
  });
  if (response.status === 400) {
    const body = await readJson(response);
    const reason = body?.error === "unknown_item"
      ? `This item id is not in the ${SHOP_NAME} catalog. Use an id from website_find_items.`
      : body?.error === "unknown_city"
        ? `${SHOP_NAME} delivers only to ${CITIES.join(", ")}.`
        : "The shop refused the request.";
    return { ok: false, reason, field: body?.error === "unknown_city" ? "city" : "item_id" };
  }
  if (response.status !== 201) throw new Error(`The shop server answered ${response.status}.`);
  const { ref, kind } = await response.json();
  return { ref, kind };
}

async function getOffer({ ref }) {
  const response = await fetch(api(`/api/offers/${encodeURIComponent(ref)}`));
  if (response.status === 404) return { found: false };
  if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
  return response.json();
}

/**
 * Return the action definitions. extra adds fields to each one, such as the bridge's
 * availability and callerOrigins.
 */
export function offerActions(extra = {}) {
  return [
    {
      name: "find_items",
      description:
        `Search the ${SHOP_NAME} catalog of headphones and portable audio. ` +
        "Returns items with id, title and price_eur (the catalog price in euros). " +
        "Changes nothing. Call it first to get the item id for website_request_offer.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            maxLength: 200,
            description: "Product words from the request, such as a model name. An empty text returns the full catalog.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: findItems,
      ...extra,
    },
    {
      name: "request_offer",
      description:
        "Get a firm offer for one catalog item and one delivery city. " +
        "The shop server signs the offer from its live stock. The offer is valid for 30 minutes. " +
        "Returns ref (the offer code) and kind: \"offer\" (in stock) or \"out_of_stock\". " +
        "Changes no stock and reserves nothing. Call it also when the item has no stock.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            maxLength: 64,
            description: "The item id from a website_find_items result.",
          },
          city: {
            type: "string",
            enum: CITIES,
            description: "The delivery city from the request.",
          },
        },
        required: ["item_id", "city"],
        additionalProperties: false,
      },
      execute: requestOffer,
      ...extra,
    },
    {
      name: "get_offer",
      description:
        "Read one signed offer by its offer code. Returns the signed offer (statement, signature, kid) " +
        "or found false. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            maxLength: 32,
            description: "The offer code from a website_request_offer result.",
          },
        },
        required: ["ref"],
        additionalProperties: false,
      },
      execute: getOffer,
      ...extra,
    },
  ];
}
