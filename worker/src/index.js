// The firm-offer-api Worker. Task 14 adds the ledger. Task 16 adds the model proxy.
// Task 24 adds the MCP server and the A2A endpoint of the ledger, and the signed Agent Card.
// The paths under /ledger/ also give the signed outcomes and the hash chain. Every other
// request gets 404.

import { A2A_PATH, handleA2a } from "./a2a.js";
import { AGENT_CARD_PATH, handleAgentCard } from "./agent-card.js";
import { LEDGER_PREFIX, handleLedger } from "./ledger.js";
import { MCP_PATH, handleMcp } from "./mcp.js";
import { PROXY_PATH, handleProxy } from "./proxy.js";
import { runWatchdog } from "./watchdog.js";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(LEDGER_PREFIX)) return handleLedger(request, env, ctx);
    if (pathname === PROXY_PATH) return handleProxy(request, env, ctx);
    if (pathname === MCP_PATH) return handleMcp(request, env);
    if (pathname === A2A_PATH) return handleA2a(request, env);
    if (pathname === AGENT_CARD_PATH) return handleAgentCard(request, env);
    return Response.json({ error: "not_found" }, { status: 404 });
  },

  // The Cron Trigger of the ledger watchdog. The handler waits for the run, so that a local
  // test of the scheduled route gets its answer after the run ends.
  async scheduled(controller, env) {
    await runWatchdog(env, controller.scheduledTime);
  },
};
