// Tests for the consent gate (sites/compare/src/consent-gate.js) and for the rule that
// resolveRefs (sites/compare/src/offer-resolver.js) asks only the shops that the buyer
// allowed in this message.
//
// The page is a static file of the comparison origin. It imports the built modules and
// uses a stub engine: an object with onConsent, consent and trace, as the runtime has.
// The last test calls the real Volta Audio bridge, so "npm run dev" must run.

import { test, expect } from "@playwright/test";

const COMPARE = "http://localhost:8788";
const VOLTA = "http://127.0.0.1:8791";
const VOLTA_HOST = "127.0.0.1:8791";
const OTHER_HOST = "127.0.0.1:8792";

// Open a blank page on the comparison origin, import the gate and make a stub engine.
// The stub card returns the decision in window.nextDecision and records each call.
async function openGatePage(page) {
  // A real file of the site, not a page from page.route: Chrome treats a fulfilled page
  // as public and then blocks its frames to 127.0.0.1 (Local Network Access checks).
  await page.goto(`${COMPARE}/links.json`);
  await page.evaluate(async () => {
    const { installConsentGate } = await import("/consent-gate.js");
    const trace = new EventTarget();
    const engine = {
      consent: new Map(),
      trace,
      onConsent: async (info) => {
        window.cardCalls.push(info.peerOrigin);
        return window.nextDecision;
      },
    };
    window.cardCalls = [];
    window.nextDecision = "allow";
    window.engine = engine;
    window.gate = installConsentGate(engine);
    // Send one trace event, as the runtime's TraceBus does.
    window.emit = (detail) => trace.dispatchEvent(new CustomEvent("event", { detail }));
    // The calls the runtime makes for one consent card on a partner network.
    window.ask = async (host, decision) => {
      window.nextDecision = decision;
      return engine.onConsent({ kind: "network", peerOrigin: host, peerLabel: host, requestText: "x" });
    };
    window.sets = () => ({ allowed: [...window.gate.allowedHosts()].sort(), declined: [...window.gate.declinedHosts()].sort() });
  });
}

test("allow for host A in this run makes A allowed", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.gate.beginRun();
    const decision = await window.ask(host, "allow");
    return { decision, ...window.sets() };
  }, VOLTA_HOST);
  expect(result.decision).toBe("allow");
  expect(result.allowed).toEqual([VOLTA_HOST]);
  expect(result.declined).toEqual([]);
});

test("decline for host B makes B declined and not allowed", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async ([a, b]) => {
    window.gate.beginRun();
    await window.ask(a, "allow");
    const decision = await window.ask(b, "decline");
    return { decision, ...window.sets() };
  }, [VOLTA_HOST, OTHER_HOST]);
  expect(result.decision).toBe("decline");
  expect(result.allowed).toEqual([VOLTA_HOST]);
  expect(result.declined).toEqual([OTHER_HOST]);
});

test("the gate keeps the runtime card: each card is shown once and its decision goes back", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.gate.beginRun();
    const decision = await window.ask(host, "decline");
    return { decision, cardCalls: window.cardCalls };
  }, VOLTA_HOST);
  expect(result.cardCalls).toEqual([VOLTA_HOST]);
  expect(result.decision).toBe("decline");
});

test("beginRun clears per-run allows", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async ([a, b]) => {
    window.gate.beginRun();
    await window.ask(a, "allow");
    await window.ask(b, "decline");
    window.gate.beginRun();
    return window.sets();
  }, [VOLTA_HOST, OTHER_HOST]);
  expect(result.allowed).toEqual([]);
  expect(result.declined).toEqual([]);
});

test("a new run in the runtime trace clears per-run allows", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.emit({ phase: "start", kind: "run", id: "s1" });
    await window.ask(host, "allow");
    const first = window.sets();
    window.emit({ phase: "start", kind: "run", id: "s2" });
    return { first, second: window.sets() };
  }, VOLTA_HOST);
  expect(result.first.allowed).toEqual([VOLTA_HOST]);
  expect(result.second.allowed).toEqual([]);
});

test('host with engine.consent value "always" stays allowed across runs without a card', async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    // Run 1: the buyer clicks "Always allow". The runtime stores it in engine.consent.
    window.emit({ phase: "start", kind: "run", id: "s1" });
    const decision = await window.ask(host, "always");
    window.engine.consent.set(host, "always");
    // Run 2: the runtime shows no card and calls the partner network.
    window.emit({ phase: "start", kind: "run", id: "s2" });
    window.emit({ phase: "start", kind: "remote_call", id: "s3", peerOrigin: host });
    return { decision, cardCalls: window.cardCalls.length, ...window.sets() };
  }, VOLTA_HOST);
  expect(result.decision).toBe("always");
  expect(result.cardCalls).toBe(1);
  expect(result.allowed).toEqual([VOLTA_HOST]);
});

test('an "always" host that this run did not call is not allowed', async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.engine.consent.set(host, "always");
    window.emit({ phase: "start", kind: "run", id: "s1" });
    return window.sets();
  }, VOLTA_HOST);
  expect(result.allowed).toEqual([]);
});

test("a consent of another kind, such as an MCP call, does not allow the host", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.gate.beginRun();
    window.nextDecision = "allow";
    await window.engine.onConsent({ kind: "mcp", phase: "call", peerOrigin: host, peerLabel: "x" });
    return window.sets();
  }, VOLTA_HOST);
  expect(result.allowed).toEqual([]);
});

test("the gate keeps the code of the last refused action of a shop, for this message only", async ({ page }) => {
  await page.goto(`${COMPARE}/links.json`);
  const result = await page.evaluate(async (host) => {
    const { installConsentGate } = await import("/consent-gate.js");
    const trace = new EventTarget();
    let next;
    const actions = { execute: async () => next };
    const gate = installConsentGate({ consent: new Map(), trace, onConsent: async () => "allow", actions });
    const run = async (result) => {
      next = [{ action: `http://${host}/volta_audio#request_offer`, requestId: "1", status: "succeeded", result }];
      const receipts = await actions.execute([]);
      return { same: receipts === next, code: gate.refusalCode(host) };
    };
    const seen = [
      await run({ ok: false, reason: "Too many.", code: "too_many_requests" }),
      await run({ ref: "ABCDEFGH", kind: "offer" }),
      await run({ ok: false, reason: "No code." }),
      await run({ ok: false, code: "too_many_requests" }),
    ];
    next = null;
    const declined = await actions.execute([]);
    gate.beginRun();
    return { seen, declined, after: gate.refusalCode(host) };
  }, VOLTA_HOST);
  expect(result.seen).toEqual([
    { same: true, code: "too_many_requests" }, { same: true, code: null }, { same: true, code: null }, { same: true, code: "too_many_requests" },
  ]);
  expect(result.declined).toBeNull();
  expect(result.after).toBeNull();
});

test("installConsentGate fails when the runtime card is not mounted", async ({ page }) => {
  await openGatePage(page);
  const message = await page.evaluate(async () => {
    const { installConsentGate } = await import("/consent-gate.js");
    try {
      installConsentGate({ consent: new Map(), trace: new EventTarget(), onConsent: null });
      return "no error";
    } catch (error) {
      return error.message;
    }
  });
  expect(message).not.toBe("no error");
});

test("the gate keeps each shop's reply text of this run", async ({ page }) => {
  await openGatePage(page);
  const result = await page.evaluate(async (host) => {
    window.emit({ phase: "start", kind: "run", id: "s1" });
    window.emit({ phase: "note", kind: "agent_result", origin: host, text: "Old reply.\nOFFER: AAAAAAAA" });
    window.emit({ phase: "start", kind: "run", id: "s2" });
    window.emit({ phase: "note", kind: "agent_result", origin: host, text: "Sonar SX-200.\nOFFER: BBBBBBBB" });
    window.emit({ phase: "note", kind: "agent_result", origin: location.host, text: "Own answer." });
    return { shop: window.gate.replies(host), own: window.gate.replies(location.host) };
  }, VOLTA_HOST);
  expect(result.shop).toEqual(["Sonar SX-200.\nOFFER: BBBBBBBB"]);
  expect(result.own).toEqual([]);
});

test("resolveRefs never calls a shop that is not allowed", async ({ page }) => {
  await openGatePage(page);
  const shopRequests = [];
  page.on("request", (request) => {
    if (request.url().startsWith(VOLTA)) shopRequests.push(request.url());
  });

  // Get a real offer from Volta Audio through its bridge, as the shop agent does.
  const ref = await page.evaluate(async (volta) => {
    const { ActionBridgeClient } = await import("/runtime/action-transport.js");
    const client = new ActionBridgeClient(`${volta}/bridge/action-bridge.html`, "Volta Audio");
    await client.connect();
    const created = await client.request("execute", {
      name: "request_offer",
      args: { product: "Sonar SX-200", city: "Kyiv" },
      requestId: crypto.randomUUID(),
    });
    client.dispose();
    return created.ref;
  }, VOLTA);
  expect(ref).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);

  const shops = [{ id: "volta", name: "Volta Audio", origin: VOLTA }];
  const resolve = (decision) =>
    page.evaluate(async ([shopList, host, offerRef, choice]) => {
      const { resolveRefs } = await import("/offer-resolver.js");
      window.emit({ phase: "start", kind: "run", id: crypto.randomUUID() });
      await window.ask(host, choice);
      window.emit({ phase: "start", kind: "remote_call", id: "r", peerOrigin: host });
      window.emit({ phase: "note", kind: "agent_result", origin: host, text: `Sonar SX-200.\nOFFER: ${offerRef}` });
      // Count each bridge frame that the resolver adds, also one that it removes again.
      let frames = 0;
      const observer = new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) if (node.nodeName === "IFRAME") frames += 1;
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      const rows = await resolveRefs([offerRef], shopList, window.gate);
      await new Promise((resolve) => setTimeout(resolve, 0));
      observer.disconnect();
      return { rows: [...rows.entries()].map(([origin, row]) => ({ origin, state: row.state, reason: row.reason ?? null })), frames };
    }, [shops, VOLTA_HOST, ref, decision]);

  // Declined: no request to the shop and no bridge frame.
  shopRequests.length = 0;
  const declined = await resolve("decline");
  expect(shopRequests).toEqual([]);
  expect(declined.frames).toBe(0);
  expect(declined.rows).toEqual([{ origin: VOLTA, state: "unconfirmed", reason: "consent_declined" }]);

  // Allowed: the code reads the offer from the bridge of that shop and checks it.
  shopRequests.length = 0;
  const allowed = await resolve("allow");
  expect(shopRequests.some((url) => url.startsWith(`${VOLTA}/bridge/`))).toBe(true);
  expect(allowed.rows).toEqual([{ origin: VOLTA, state: "confirmed", reason: null }]);
  expect(allowed.frames).toBe(1);
});
