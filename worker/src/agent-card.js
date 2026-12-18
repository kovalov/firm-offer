// The A2A Agent Card of Firm Offer, signed by the ledger key (A2A 1.0.1, section 8.4).
//
// The comparison site forwards /.well-known/agent-card.json to this Worker
// (sites/compare/functions/.well-known/agent-card.json.js), so the card stays at its public
// address. The Worker signs the card when a client asks for it: the private ledger key is
// only in the Worker secret LEDGER_SIGNING_JWK, and no build or file has it. Ed25519
// signatures are deterministic, so each request gets the same text.
//
// The card template is agent-card.template.json. Its tokens {{origin:compare}} and
// {{origin:api}} both become PUBLIC_ORIGIN: the comparison site also serves the API.
// The JWS header names the public key: kid "l1", JWK Set at <PUBLIC_ORIGIN>/ledger/key.
//
// Without LEDGER_SIGNING_JWK the Worker serves the card without "signatures", so NANDA and
// the stage 1 check still get a valid card. scripts/live-check.mjs fails in that case.

import TEMPLATE from "./agent-card.template.json" with { type: "json" };
import { signAgentCard } from "../../shared/agent-card-signature.js";
import { KEY_ROUTE, LEDGER_KID } from "./ledger.js";

export { LEDGER_KID };

export const AGENT_CARD_PATH = "/.well-known/agent-card.json";
const TEMPLATE_TEXT = JSON.stringify(TEMPLATE);
const ORIGIN_TOKENS = new Set(["compare", "api"]);

const CORS = { "Access-Control-Allow-Origin": "*" };
const ALLOW = "GET, HEAD, OPTIONS";

function checkOrigin(origin) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`PUBLIC_ORIGIN is not a URL: ${origin}`);
  }
  if (url.origin !== origin || !["https:", "http:"].includes(url.protocol)) {
    throw new Error(`PUBLIC_ORIGIN must be an origin with no path, such as https://firm-offer.pages.dev: ${origin}`);
  }
}

/**
 * Build the card for the public origin of the comparison site. Throw for an empty or bad
 * origin, and for a token other than {{origin:compare}} and {{origin:api}}.
 */
export function buildAgentCard(publicOrigin, templateText = TEMPLATE_TEXT) {
  checkOrigin(publicOrigin);
  const text = templateText.replace(/\{\{origin:([a-z0-9_-]+)\}\}/g, (_, name) => {
    if (!ORIGIN_TOKENS.has(name)) throw new Error(`The card template has an unknown origin token: ${name}`);
    return publicOrigin;
  });
  return JSON.parse(text);
}

/** Return the card, signed when the Worker has the ledger key. */
async function signedCard(env) {
  const card = buildAgentCard(env.PUBLIC_ORIGIN);
  if (!env.LEDGER_SIGNING_JWK) return card;
  try {
    const privateJwk = JSON.parse(env.LEDGER_SIGNING_JWK);
    return await signAgentCard(card, privateJwk, { kid: LEDGER_KID, jku: `${env.PUBLIC_ORIGIN}${KEY_ROUTE}` });
  } catch (error) {
    // A bad secret must not take the card away from A2A clients and NANDA. The card goes out
    // without signatures, and scripts/live-check.mjs reports it. The log has no key data.
    console.error(`agent-card: LEDGER_SIGNING_JWK cannot sign (${error?.name ?? "Error"}). The card goes out without signatures.`);
    return card;
  }
}

export async function handleAgentCard(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...CORS, "Access-Control-Allow-Methods": ALLOW, "Access-Control-Allow-Headers": "*" },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { ...CORS, Allow: ALLOW } });
  }
  let card;
  try {
    card = await signedCard(env);
  } catch (error) {
    // Only a bad PUBLIC_ORIGIN or template gets here: signedCard catches a bad key.
    console.error(`agent-card: the card cannot be built: ${error?.message ?? error}`);
    return Response.json({ error: "agent_card_unavailable" }, { status: 500, headers: CORS });
  }
  const headers = { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" };
  return new Response(request.method === "HEAD" ? null : `${JSON.stringify(card, null, 2)}\n`, { headers });
}
