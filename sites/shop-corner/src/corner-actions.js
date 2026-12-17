// The one action of Corner Gadget: find_items in the static catalog (catalog.json).
// The page (site-actions.js) and the action bridge (bridge/bridge-actions.js) register the
// same definition. Corner Gadget has no server, so it makes no offers and signs nothing.

const MAX_QUERY_LENGTH = 200;

/**
 * Return letters and digits only, in lower case, so "SX-200" and "sx200" match.
 */
function fold(text) {
  return String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Search like the server of a signing shop (shop-server/handlers.js, handleItems): the
 * items whose title or id contains at least one word of the query (2 characters or
 * more), the best match first. An empty query returns the whole catalog.
 */
function search(items, query) {
  const q = String(query ?? "");
  const words = q.split(/\s+/).map(fold).filter((word) => word.length >= 2);
  if (words.length === 0) return q.trim() === "" ? items : [];
  return items
    .map((item) => {
      const text = fold(`${item.title} ${item.id}`);
      return { item, score: words.filter((word) => text.includes(word)).length };
    })
    .filter((entry) => entry.score > 0)
    .sort((x, y) => y.score - x.score)
    .map((entry) => entry.item);
}

async function findItems({ query }) {
  const response = await fetch(new URL("./catalog.json", import.meta.url).href);
  if (!response.ok) throw new Error(`The catalog file answered ${response.status}.`);
  const { items } = await response.json();
  return {
    items: search(items, String(query ?? "").slice(0, MAX_QUERY_LENGTH))
      .map(({ id, title, price_eur, stock }) => ({ id, title, price_eur, in_stock: stock > 0 })),
  };
}

/**
 * Return the action definitions. extra adds fields to each one, such as the bridge's
 * availability and callerOrigins.
 */
export function cornerActions(extra = {}) {
  return [
    {
      name: "find_items",
      description:
        "Search the Corner Gadget catalog of headphones and portable audio. " +
        "Returns items with id, title, price_eur (the shelf price in euros) and in_stock. " +
        "Changes nothing. Corner Gadget gives no signed offers.",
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
  ];
}
