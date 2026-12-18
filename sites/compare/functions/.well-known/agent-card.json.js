// /.well-known/agent-card.json: forwarded to the firm-offer-api Worker (see api-forward.js),
// which signs the card with the ledger key (worker/src/agent-card.js).
export { onRequest } from "../../api-forward.js";
