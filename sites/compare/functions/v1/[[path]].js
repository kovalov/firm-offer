// /v1/*: forwarded to the firm-offer-api Worker (see api-forward.js). The Worker answers
// /v1/chat/completions and gives JSON 404 for other paths.
export { onRequest } from "../../api-forward.js";
