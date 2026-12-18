// The firm-offer-api Worker. Task 14 adds the ledger. Task 16 adds the model proxy.
// Task 24 adds the MCP server and the A2A endpoint of the ledger. Every other request gets 404.

import { A2A_PATH, handleA2a } from "./a2a.js";
import { LEDGER_PATH, handleLedger } from "./ledger.js";
import { MCP_PATH, handleMcp } from "./mcp.js";
import { PROXY_PATH, handleProxy } from "./proxy.js";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === LEDGER_PATH) return handleLedger(request, env);
    if (pathname === PROXY_PATH) return handleProxy(request, env);
    if (pathname === MCP_PATH) return handleMcp(request, env);
    if (pathname === A2A_PATH) return handleA2a(request, env);
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
