// The origins of one environment of sites.config.json.
//
// The public API origin is the origin of the comparison site: its Pages Functions forward
// the API routes (/a2a, /mcp, /ledger/promises, /v1/chat/completions) to the firm-offer-api
// Worker. So sites.config.json gives no "api" origin, and a new address of the comparison
// site changes the API addresses too. The token {{origin:api}} and the "api" key of the
// result name this origin.

/**
 * Return the origins of the environment, with "api" set to the origin of "compare".
 * Throw an error when the environment does not exist or has no "compare" origin.
 */
export function environmentOrigins(config, env) {
  const origins = config.environments?.[env];
  if (!origins) {
    throw new Error(`Unknown environment "${env}". Use one of: ${Object.keys(config.environments ?? {}).join(", ")}.`);
  }
  if (typeof origins.compare !== "string" || origins.compare === "") {
    throw new Error(`The environment "${env}" has no origin for "compare".`);
  }
  if ("api" in origins) {
    throw new Error(`The environment "${env}" sets "api". Remove it: the API origin is the origin of "compare".`);
  }
  return { ...origins, api: origins.compare };
}
