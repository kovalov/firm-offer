// The cards of the shops while the assistant asks them, before the page has a row to show.
//
// Each card says what the page knows now: the shop waits for the buyer's answer, the shop has
// the request, the buyer declined, or nobody asked it yet. The facts come from the consent gate
// (consent-gate.js) and from the open consent card, never from a model's text.

const TEXT = {
  card: ["wait", "Waiting for you", "Allow or decline in the assistant."],
  allowed: ["wait", "Waiting for the shop", "The page checks its answer."],
  declined: ["sleep", "Not asked", "You declined."],
  idle: ["sleep", "Not asked yet", ""],
};

function stateOf(host, gate, openHost) {
  if (openHost === host) return "card";
  if (gate.declinedHosts().has(host)) return "declined";
  return gate.allowedHosts().has(host) ? "allowed" : "idle";
}

function card(shop, state) {
  const [seal, title, line] = TEXT[state];
  const item = document.createElement("li");
  item.dataset.asking = state;
  item.dataset.seal = seal;
  const name = document.createElement("h3");
  name.textContent = shop.name;
  const strong = document.createElement("strong");
  strong.textContent = title;
  item.append(name, strong);
  if (line) {
    const text = document.createElement("p");
    text.textContent = line;
    item.append(text);
  }
  return item;
}

/**
 * section: the #asking section. shops: the shop list of the page. messages: the messages of the
 * runtime chat. Return { start, stop }: start() for a new request, stop() when the page shows rows
 * or the message ends.
 */
export function installAskingShops({ section, shops, gate, messages }) {
  const list = section.querySelector("ul");
  const listed = shops.filter((shop) => shop.expected !== false);
  let shown = "";

  function draw() {
    if (section.hidden) return;
    const actions = messages.querySelector(".ns-consent:not(.ns-action-window) .ns-consent-actions");
    const openHost = actions?.closest(".ns-consent").querySelector(".ns-consent-sub")?.textContent.split(" ")[0] ?? null;
    const states = listed.map((shop) => stateOf(new URL(shop.origin).host, gate, openHost));
    if (states.join() === shown) return;
    shown = states.join();
    list.replaceChildren(...listed.map((shop, index) => card(shop, states[index])));
  }

  // The gate keeps a decision just after the runtime changed the card.
  new MutationObserver(() => setTimeout(draw)).observe(messages, { childList: true, subtree: true });

  return {
    start() {
      section.hidden = false;
      shown = "";
      draw();
    },
    stop() {
      section.hidden = true;
    },
  };
}
