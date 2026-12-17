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
// The gate also keeps what the runtime refused or what failed in this message (Task 8).
// The row of a shop takes these facts from the trace, never from a model's text:
// - "composition_limit" from this page: the runtime skipped the call to that shop, before
//   any card (a limit for one message).
// - "composition_skip" or "composition_limit" from a shop's own network: the runtime
//   refused a call inside that shop's network, such as a call to itself.
// - "remote_fetch" or "remote_call" that ends with an error: the shop's network failed.
// - a "tool" span of this page that ends with an error: the call of that shop tool failed,
//   such as a shop that is not in allowed_peers.
// - "consent" with decision "declined": the buyer declined the card.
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
  let skipped = new Set();
  let innerSkips = new Set();
  let failed = new Set();
  let failedTools = new Set();
  const ownHost = typeof location === "undefined" ? "" : location.host;

  function beginRun() {
    allowed = new Set();
    declined = new Set();
    called = new Set();
    replies = new Map();
    skipped = new Set();
    innerSkips = new Set();
    failed = new Set();
    failedTools = new Set();
  }

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return null;
    }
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
    const fromPage = detail.origin === ownHost;
    if (detail.kind === "run" && detail.phase === "start") {
      beginRun();
    } else if ((detail.kind === "remote_call" || detail.kind === "remote_fetch") && typeof detail.peerOrigin === "string") {
      if (detail.phase === "start") called.add(detail.peerOrigin);
      if (detail.phase === "end" && detail.status === "error") failed.add(detail.peerOrigin);
    } else if (detail.kind === "composition_limit" && fromPage) {
      const host = hostOf(detail.target);
      if (host) skipped.add(host);
    } else if ((detail.kind === "composition_limit" || detail.kind === "composition_skip") && typeof detail.origin === "string") {
      innerSkips.add(detail.origin);
    } else if (detail.kind === "tool" && detail.phase === "end" && detail.status === "error" && fromPage) {
      failedTools.add(String(detail.tool));
    } else if (detail.kind === "consent" && detail.decision === "declined" && fromPage && typeof detail.peerOrigin === "string") {
      declined.add(detail.peerOrigin);
      allowed.delete(detail.peerOrigin);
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
    // What the runtime refused or what failed in this message (see the top of the file).
    runtimeEvents() {
      return {
        skipped: new Set(skipped),
        innerSkips: new Set(innerSkips),
        failed: new Set(failed),
        failedTools: new Set(failedTools),
      };
    },
  };
}
