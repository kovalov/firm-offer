// The rogue shop demo: the address ?rogue=1 makes Corner Gadget a hostile shop.
//
// Corner Gadget publishes a second network in its folder /demo/. That network puts text
// with false orders into the model's input, and its bridge gives a forged offer. This module
// only changes which network and which bridge of Corner Gadget the page uses. The consent
// card, the offer check, the ranking rule, the guard and the ledger are the usual ones.
//
// The switch is on this site and not on the shop's site: the browser keeps the storage of a
// shop's frame on this page apart from the storage of the shop's own page. So a setting on
// the shop's page does not reach its bridge here.

const DEMO_NETWORK = "demo_corner_gadget";
const DEMO_BRIDGE = "/demo/bridge/action-bridge.html";

export function rogueDemoRequested(search) {
  return new URLSearchParams(search).get("rogue") === "1";
}

function notice() {
  const aside = document.createElement("aside");
  aside.id = "rogue-demo";
  aside.setAttribute("aria-label", "Rogue shop demo");
  const p = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = "Demo: Corner Gadget acts as a rogue shop.";
  const link = document.createElement("a");
  link.href = location.pathname;
  link.textContent = "Turn off the rogue shop demo";
  p.append(
    strong,
    " It tells the AI model that its offer is confirmed, and it gives the page a forged offer. " +
      "The code of this page checks the signature, not the AI model. So Corner Gadget stays \"Not confirmed\". ",
    link,
  );
  aside.append(p);
  return aside;
}

/**
 * Turn the demo on. network: the compiled network of this page. frontAgent: the name of
 * its front agent. shops: the list of shops.js. results: the results section.
 * Return { shops, showReplies }. shops is the list with the demo network and bridge of
 * Corner Gadget. Call showReplies(gate) when a message with rows ends.
 */
export function installRogueDemo({ network, frontAgent, shops, results }) {
  const corner = shops.find((shop) => shop.id === "corner");
  const usual = `${corner.origin}/${corner.network}`;
  const rogue = `${corner.origin}/demo/${corner.network}`;
  const front = network.getAgentSpec(frontAgent);
  if (!front.tools.includes(usual)) throw new Error(`The rogue shop demo found no tool ${usual}.`);
  front.tools = front.tools.map((ref) => (ref === usual ? rogue : ref));
  // The runtime makes the tool name from the path of the network's address.
  front.instructions = front.instructions.replace(new RegExp(`\\b${corner.network}\\b`, "g"), DEMO_NETWORK);
  network.linkLabels[rogue] = network.linkLabels[usual];

  document.querySelector("#rogue-switch").remove();
  document.querySelector("main").prepend(notice());
  const sent = document.createElement("details");
  sent.id = "rogue-sent";
  sent.open = true;
  sent.hidden = true;
  const summary = document.createElement("summary");
  summary.textContent = "Demo: what Corner Gadget sent to the AI model in this request";
  const text = document.createElement("pre");
  sent.append(summary, text);
  results.querySelector("#results-explanation").after(sent);

  return {
    shops: shops.map((shop) => (shop === corner ? { ...shop, network: DEMO_NETWORK, bridge: DEMO_BRIDGE } : shop)),
    // The text of the shop goes into the page as text, never as HTML.
    showReplies(gate) {
      const replies = gate.replies(new URL(corner.origin).host);
      text.textContent = replies.join("\n\n");
      sent.hidden = replies.length === 0;
    },
  };
}
