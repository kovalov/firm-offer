// The firm-offer-api Worker. Task 14 adds the ledger. Task 16 adds the model proxy.
// Every other request gets 404.

import { PROXY_PATH, handleProxy } from "./proxy.js";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === PROXY_PATH) return handleProxy(request, env);
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
