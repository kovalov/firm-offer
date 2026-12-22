// /ledger/*: forwarded to the firm-offer-api Worker (see api-forward.js). The Worker answers
// /ledger/promises, /ledger/answers, /ledger/stock-changes, /ledger/deliveries, /ledger/entries,
// /ledger/checkpoint and /ledger/key, and gives JSON 404 for other paths.
export { onRequest } from "../../api-forward.js";
