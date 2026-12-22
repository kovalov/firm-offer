// The offer actions of a signing shop. The page (site-actions.js) and the action bridge
// (bridge/bridge-actions.js) register the same definitions, so one network fits both.
// Each action calls the shop's own server on the same origin. The server signs the offer.
// The actions read only: a request for an offer changes no stock.

import { itemByName } from "./item-name.js";
import { SHOP_NAME } from "./shop-config.js";

const CITIES = ["Kyiv", "Lviv", "Odesa", "Warsaw", "Berlin"];
// The most near items that an offer action gives to the agent.
const MAX_NEAR_ITEMS = 5;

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

// Find the item and send one offer request to the shop server. Both offer actions use it, so the
// agent gets the same answer for the same fault. Return { body } for a signed offer, or { answer }.
//
// The code finds the item, so the agent asks for the offer in its first step. When the agent
// read the catalog first, it sometimes asked for a city that the request gave, and signed nothing.
async function postOfferRequest(path, { product, city }) {
  const { items } = await findItems({ query: product });
  const item = itemByName(items, product);
  // Near items are not a refusal with ok false: the agent tells the visitor the reason of a
  // refusal and stops, but here it must select an item.
  if (!item && items.length) return { answer: { kind: "near_items", items: items.slice(0, MAX_NEAR_ITEMS) } };
  if (!item) return { answer: { ok: false, reason: `No item in the ${SHOP_NAME} catalog matches these words.`, field: "product" } };
  const response = await fetch(api(path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item_id: item.id, city }),
  });
  if (response.status === 400) {
    const body = await readJson(response);
    return body?.error === "unknown_city"
      ? { answer: { ok: false, reason: `${SHOP_NAME} delivers only to ${CITIES.join(", ")}.`, field: "city" } }
      : { answer: { ok: false, reason: "The shop refused the request.", field: "product" } };
  }
  if (response.status === 429) {
    const wait = Number(response.headers.get("retry-after")) > 60 ? "after 00:00 UTC" : "in one minute";
    const reason = `${SHOP_NAME} got too many requests from your network and signed no offer. Try again ${wait}.`;
    return { answer: { ok: false, reason, code: "too_many_requests" } };
  }
  if (response.status !== 201) throw new Error(`The shop server answered ${response.status}.`);
  return { body: await response.json() };
}

async function requestOffer(input) {
  const { answer, body } = await postOfferRequest("/api/offers", input);
  return answer ?? { ref: body.ref, kind: body.kind };
}

async function requestOptions(input) {
  const { answer, body } = await postOfferRequest("/api/offer-options", input);
  return answer ?? { ref: body.ref, kind: body.kind, count: body.count };
}

async function getOffer({ ref }) {
  const response = await fetch(api(`/api/offers/${encodeURIComponent(ref)}`));
  if (response.status === 404) return { found: false };
  if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
  return response.json();
}

async function getOfferOptions({ ref }) {
  const response = await fetch(api(`/api/offers/${encodeURIComponent(ref)}/options`));
  if (response.status === 404) return { found: false };
  if (!response.ok) throw new Error(`The shop server answered ${response.status}.`);
  const { offers } = await response.json();
  return { offers };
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
        "Changes nothing.",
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
        "Get a firm offer for one product and one delivery city. The shop finds the item in its catalog. " +
        "The shop server signs the offer from its live stock. The offer is valid for 30 minutes. " +
        "Returns ref (the offer code) and kind: \"offer\" (in stock) or \"out_of_stock\". " +
        "Changes no stock and reserves nothing. Call it also when the item has no stock. " +
        "When no item has exactly this name, it signs nothing and returns kind \"near_items\" and items.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          product: {
            type: "string",
            maxLength: 200,
            description: "The product words from the request, such as a model name.",
          },
          city: {
            type: "string",
            enum: CITIES,
            description: "The delivery city from the request.",
          },
        },
        required: ["product", "city"],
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
    {
      name: "request_options",
      description:
        "Get firm offers with different delivery dates for one product and one delivery city. The shop finds the item in its catalog. " +
        "The shop server signs two or three offers from its live stock. " +
        "They are a faster offer, the standard offer and a later offer at a lower price. " +
        "Each offer is valid for 30 minutes. " +
        "Returns ref (the offer code of the standard offer), kind and count (the number of signed offers). " +
        "Changes no stock and reserves nothing. Call it also when the item has no stock. " +
        "When no item has exactly this name, it signs nothing and returns kind \"near_items\" and items.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          product: {
            type: "string",
            maxLength: 200,
            description: "The product words from the request, such as a model name.",
          },
          city: {
            type: "string",
            enum: CITIES,
            description: "The delivery city from the request.",
          },
        },
        required: ["product", "city"],
        additionalProperties: false,
      },
      execute: requestOptions,
      ...extra,
    },
    {
      name: "get_offer_options",
      description:
        "Read the signed offers of one set by the offer code of the standard offer. " +
        "Returns offers (a list of signed offers) or found false. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            maxLength: 32,
            description: "The offer code from a website_request_options result.",
          },
        },
        required: ["ref"],
        additionalProperties: false,
      },
      execute: getOfferOptions,
      ...extra,
    },
  ];
}
