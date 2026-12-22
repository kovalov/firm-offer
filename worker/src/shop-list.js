// The shops that the comparison site asks, for the MCP tools (mcp.js).
//
// The names come from the shop list of the comparison site and the origins from
// sites.config.json, so the Worker has no second list. PUBLIC_ORIGIN, the origin of the
// comparison site, selects the environment.

import config from "../../sites.config.json" with { type: "json" };
import { SHOPS } from "../../sites/compare/src/shops.js";

function shopOrigins(publicOrigin) {
  const environments = Object.values(config.environments);
  return environments.find((origins) => origins.compare === publicOrigin) ?? config.environments.prod;
}

/**
 * Return the shops that the comparison site asks.
 *
 * :param env: The Worker environment with PUBLIC_ORIGIN. Another origin gives the production shops.
 * :returns: [{ name, origin, signs_offers }]. signs_offers is true for a shop that is built
 *   with the signing code (shop-site/signing).
 */
export function listedShops(env) {
  const origins = shopOrigins(env.PUBLIC_ORIGIN);
  return SHOPS.map(({ id, name }) => ({
    name,
    origin: origins[id],
    signs_offers: config.sites[id].shopSite.includes("signing"),
  }));
}
