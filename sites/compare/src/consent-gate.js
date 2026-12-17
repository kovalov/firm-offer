// The consent gate: the record of what the buyer allowed in this message.
//
// The runtime asks the buyer before it calls a partner network, but it does not tie that
// answer to anything else on the page. "Allow" applies to one network call. Only
// "Always allow" stays, in engine.consent, until the page reloads. The page code reads
// each offer from the shop's bridge itself, so it must know which shops the buyer allowed.
//
// installConsentGate wraps engine.onConsent. Install it after mountApp: the wrapper
// calls the runtime's own consent card and keeps its decision. The gate also reads the
// runtime trace. A "run" event starts a new message. A "remote_call" event shows that this
// message called a partner network. An "agent_result" event from another host gives the
// text that the shop's agent wrote.
//
// Hosts are the runtime's peerOrigin values: host and port, such as "127.0.0.1:8791".
// Compare them with new URL(origin).host, not with an origin.

const ALWAYS = "always";

/**
 * Wrap engine.onConsent and follow the runtime trace.
 *
 * Return a gate with these functions:
 * - beginRun(): start a new message. It forgets the decisions and replies of the last one.
 * - allowedHosts(): the hosts the buyer allowed in this message, plus the hosts with
 *   "always" in engine.consent that this message called.
 * - declinedHosts(): the hosts the buyer declined in this message.
 * - replies(host): the texts that the agents of this host wrote in this message.
 */
export function installConsentGate(engine) {
  const runtimeCard = engine?.onConsent;
  if (typeof runtimeCard !== "function") {
    throw new Error("The runtime consent card is not mounted. Install the consent gate after mountApp.");
  }

  let allowed = new Set();
  let declined = new Set();
  let called = new Set();
  let replies = new Map();
  const ownHost = typeof location === "undefined" ? "" : location.host;

  function beginRun() {
    allowed = new Set();
    declined = new Set();
    called = new Set();
    replies = new Map();
  }

  engine.onConsent = async (info) => {
    const decision = await runtimeCard(info);
    // Only a card for a partner network allows a shop. An MCP card is about another service.
    if (info?.kind === "network" && typeof info.peerOrigin === "string") {
      const host = info.peerOrigin;
      if (decision === "allow" || decision === ALWAYS) {
        allowed.add(host);
        declined.delete(host);
      } else if (decision === "decline") {
        declined.add(host);
        allowed.delete(host);
      }
    }
    return decision;
  };

  engine.trace?.addEventListener?.("event", (event) => {
    const detail = event.detail;
    if (!detail) return;
    if (detail.kind === "run" && detail.phase === "start") {
      beginRun();
    } else if (detail.kind === "remote_call" && detail.phase === "start" && typeof detail.peerOrigin === "string") {
      called.add(detail.peerOrigin);
    } else if (detail.kind === "agent_result" && typeof detail.origin === "string" && detail.origin !== ownHost) {
      const list = replies.get(detail.origin) ?? [];
      list.push(String(detail.text ?? ""));
      replies.set(detail.origin, list);
    }
  });

  return {
    beginRun,
    allowedHosts() {
      const hosts = new Set(allowed);
      for (const [host, value] of engine.consent ?? []) {
        if (value === ALWAYS && called.has(host) && !declined.has(host)) hosts.add(host);
      }
      return hosts;
    },
    declinedHosts() {
      return new Set(declined);
    },
    replies(host) {
      return [...(replies.get(host) ?? [])];
    },
  };
}
