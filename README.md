# Firm Offer

Firm Offer shows a buyer which shops make a firm promise on stock, price and delivery date before the buyer pays. Each shop signs its offer from live stock. Code on the page checks the signature, not the AI model. The confirmed promises go into a public ledger.

Firm Offer is an entry for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). It follows the [Worldwide Agentic Web MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md).

## Live sites

| Site | Address | Role |
|---|---|---|
| Firm Offer | https://firm-offer.pages.dev | The comparison site. Start here. |
| Volta Audio | https://voltaudio-shop.pages.dev | Demo shop. Signs offers. |
| Northbeam Electronics | https://northbeam-electronics.pages.dev | Demo shop. Signs offers. |
| Corner Gadget | https://cornergadget-shop.pages.dev | Demo shop. Gives no signed offers. |

The comparison site pays for the default AI model. You do not need a key.

## The problem

A shop page says "in stock" and shows a delivery date. These words are not a promise. Often a manager gives the real answer one to three days later. Sometimes the answer comes after the buyer pays: the item is not in stock, and the shop starts a refund.

An agent that reads the same shop page gets the same unreliable "in stock". Firm Offer does not guarantee stock. It shows something smaller and true: before you pay, you see which shop made a signed commitment and which shop did not.

## What the buyer sees

Each shop gets one of three states:

| State | When |
|---|---|
| **Confirmed** | The page got the shop's signed offer from the shop's own domain. The signature is correct, the offer is for this shop, and the offer did not expire. The row shows the price, the delivery date and a countdown to the expiry time. When the offer expires, the row changes to "Not confirmed" with the reason, unless you reserved the item or the shop's reservation window is open. |
| **Not confirmed** | Any check failed, or the shop gave no signed offer. The row gives the reason in one line, for example "The shop gave no signed offer." or "You declined to contact this shop." |
| **Out of stock** | The shop's server said that it has no stock. The row can show an alternative item from the shop. |

"Not confirmed" is the default. Only code can change a row to "Confirmed", and only after every check passes. A price or a date from the model's text never goes into the table.

"Confirmed" is a signed promise, not a reservation. The reservation happens later, in the shop's own window.

## Try it

1. Open https://firm-offer.pages.dev.
2. Type a product, for example `Sonar SX-200` or `Halo H3`. Select a delivery city.
3. Optional: set "Needed by" and "Maximum price, EUR". These two values stay on the page. The shops and the model do not get them.
4. Click "Find firm offers".
5. The assistant shows one consent card for each shop. Click "Allow" or "Decline" on each card.
6. Read the table. `Sonar SX-200` usually shows all three states. Volta Audio: Confirmed. Northbeam Electronics: Out of stock, with an alternative. Corner Gadget: Not confirmed.
7. Optional: click "Record promises in the ledger". The page shows what it will record. Click "Record" to write it.
8. Optional: click "Reserve" on a confirmed row. The shop opens its own window. You confirm or cancel the reservation there.

One request takes about 25 to 30 seconds after the consent cards. The small model sometimes gives no offer code. Then the row is "Not confirmed", never a false "Confirmed".

## How it works

### Participants

| Part | Where it runs | What it does |
|---|---|---|
| Comparison site | Cloudflare Pages, `firm-offer.pages.dev` | Takes the request, calls the shop networks, checks and ranks the offers, shows the table. Its Pages Functions send the API routes (`/a2a`, `/mcp`, `/ledger/promises`, `/v1/chat/completions`) to the API Worker through a service binding. |
| API Worker | Cloudflare Worker, `firm-offer-api` | Keeps the ledger of promises and serves it over HTTP, MCP and A2A. Pays for the default model through a proxy with limits. |
| Signing shop (Volta, Northbeam) | Cloudflare Pages with Pages Functions and D1, on its own domain | Publishes its agent network and public key. Signs offers from live stock. Makes reservations in its own window. |
| Shop without signing (Corner) | Cloudflare Pages, static files | Publishes an agent network that answers with text only |

Each site has its own origin, so the browser treats each shop as a separate party.

### From request to table

1. The buyer's request goes to the front agent `firm_offer_assistant`. The deadline and the maximum price stay in private page context.
2. For each shop, the runtime shows a consent card. After "Allow", the runtime loads the shop's named network from the shop's domain and runs it in the buyer's browser.
3. The shop agent maps the request to an item in its catalog. It calls the read action `request_offer` of its own bridge. The shop server checks live stock and signs an offer: item, price, delivery date for the city, issue time and expiry time (30 minutes). The stock does not change.
4. The shop agent returns a short offer code in its text. The model carries only this code.
5. Code on the comparison site gets the offer with the read action `get_offer` from the bridge of the same shop. It calls only a domain that the buyer allowed in this request. It never uses an address from the model's text.
6. Code checks the Ed25519 signature over the canonical JSON of the offer with the shop's key from `/.well-known/firm-offer-key.json` on the shop's domain. It also checks the shop, the expiry time and every field.
7. A ranking rule in code orders the rows. The deadline and the maximum price apply only to confirmed offers. An offer outside the buyer's limits stays in the table with the reason.
8. The second agent, `offer_explainer`, explains the result in words. It gets states and reasons only, no prices and no dates. If its text has a number that the page did not check, a guard replaces the whole text with a summary from the table rows.

### Code enforces consent

The runtime asks the buyer before each call to a shop network. The runtime does not stop the page's own code from a direct call to a shop's bridge. Firm Offer adds this limit itself. `sites/compare/src/consent-gate.js` records each answer on a consent card for the current request. The page calls a shop's bridge only when the runtime called that shop in this request and the buyer allowed it. "Allow" counts for this request only. "Always allow" counts only for a shop that the runtime called in this request. The test `resolveRefs never calls a shop that is not allowed` in `tests/e2e/consent-gate.spec.js` checks this.

### Ledger of promises

- The buyer sees the records before the page sends them, and must click "Record".
- The Worker does not trust the browser. Before it writes a record, it gets the shop's public key from the shop's domain and checks the signature again.
- A second write of the same offer does not make a duplicate. A record with a bad signature gets a refusal.
- The ledger keeps the shop, the item, the price and the dates of the promise. It keeps no buyer data and no city field. The delivery date can still hint at the city. We accept this, because without the date the promise loses its main content.
- Any site can read the ledger: `GET https://firm-offer.pages.dev/ledger/promises?shop=<shop origin>`. The answer has `demo: true`.
- Agents can read the ledger over MCP: `https://firm-offer.pages.dev/mcp` (Streamable HTTP, no session). The one tool, `get_shop_promises`, takes a shop origin and returns the same record as the GET route.
- The comparison site publishes an A2A Agent Card at `https://firm-offer.pages.dev/.well-known/agent-card.json`. Its JSON-RPC interface (A2A 1.0) is `https://firm-offer.pages.dev/a2a`. Send a message with a shop origin, and the agent answers with the shop's promises. No model takes part.
- `agent-mcp.json` keeps `"available": false` for the agent network, because the network runs in the browser. Its field `ledger_mcp` names the ledger MCP server.

### Open offer format

- [OFFER.md](OFFER.md) describes the signed offer: the statement, the canonical JSON, the Ed25519 signature, the key address and the check, with a test vector. A shop can add firm offers to its own site with this file and the reference code.
- The check page `https://firm-offer.pages.dev/verify.html` checks any offer link or pasted offer with the same code as the comparison page. A link of the form `verify.html?offer=<offer link>` opens the result in one click.

### Model

- By default the site pays. The Worker proxy accepts only the allowed model (`alibaba/qwen3.8-flash`), counts calls for each visitor and stops at a total spending cap. When a limit stops a call, the buyer sees a message in text.
- The buyer can add an own key in the assistant panel. Then model calls go to the key router of the runtime, not to the proxy. The shop networks run on the buyer's router too. No request to a shop contains the key.

## Interoperability checks (section 6 of the profile)

| Check | How Firm Offer meets it | Test |
|---|---|---|
| Publish a two-agent network and a manifest from an ordinary HTTPS host | `firm_offer_desk` has `firm_offer_assistant` and `offer_explainer`. Each site is on Cloudflare Pages. | `check_site.mjs` from the contest repository gives `Result: PASS` on all four live sites |
| Run with the site's default router and model, and with a user key | The Worker proxy pays by default. A user key goes to the key router. | `tests/e2e/byok.spec.js`, `tests/http/proxy.test.js` |
| Call an internal agent and a grounded capability | The front agent calls `offer_explainer` and the local site action `check_offers` | `tests/e2e/one-shop.spec.js`. `check_site.mjs` gives `PASS P3` on the live comparison site. |
| After approval, load a named network from a second origin and run it in the caller's browser | Each shop network loads from its own domain after a consent card | `tests/e2e/three-shops.spec.js`. `check_partner.mjs` gives `OK` for each shop from `https://firm-offer.pages.dev`. |
| The second site never gets the user key and cannot change the caller's router | No request to a shop origin contains the key. Shop networks run on the caller's router. | `tests/e2e/byok.spec.js`: `no request to any shop origin contains the key`, `shop networks run on the caller's router` |
| Private context is absent at the peer | The deadline and the maximum price stay on the page | `tests/e2e/three-shops.spec.js`: `no request to any shop origin contains the deadline or the max price`, `no captured model prompt contains the deadline or the max price` |
| Stop an invalid network, a cycle, an over-budget request and a denied origin with visible errors | Each case gives a visible error and a "Not confirmed" row with a reason | `tests/e2e/failures.spec.js`: broken network, self-calling network, origin not in `allowed_peers`, fifth shop over the 4-call limit |

The end-to-end tests run on a stub model with recorded answers. Thus they give the same result on each run and cost nothing.

## Demo data

- The three shops, their catalogs and their stock are demo data. They are not real shops.
- The "kept" and "broken" outcomes in the ledger are demo data. They are not the history of real shops. The page and the ledger API both say so.
- No payment happens. The reservation in the shop's window holds one unit for 15 minutes and then ends.

A real outcome check is the next step. For example, a shop's delivery events can show if the shop kept the promised date.

## Run locally

You need Node.js 22 or later.

```bash
npm ci
npx playwright install chromium
```

Unit tests and HTTP tests (they start local Workers with Wrangler and use no Cloudflare account):

```bash
npm test
```

End-to-end tests on a stub model. Build the test environment and start the sites in one terminal:

```bash
npm run build -- --env test
npm run dev -- --env test
```

Then run the tests in a second terminal:

```bash
npm run e2e
```

To use the sites yourself on a real model:

```bash
npm run build
npm run dev
```

Open http://localhost:8788. For the default model, put an Otari key in `worker/.dev.vars` as `OTARI_API_KEY=<your key>` before `npm run dev`. You can also leave that file out and add your own key in the assistant panel.

`npm run dev` makes a local D1 database and a local signing key for each signing shop. It uses no Cloudflare account. Stop it with Ctrl+C.

Other commands:

- `npm run runtime:check` compares the runtime copy in each built site with the pinned files in `vendor/agentic-web`. Run it after a build.
- `npm run build -- --env prod` builds the sites for the live addresses.

## Repository layout

| Path | Contents |
|---|---|
| `sites/compare/` | The comparison site: page, agent network, consent gate, offer check, results table, ledger panel, Pages Functions for the API routes |
| `sites/shop-volta/`, `sites/shop-northbeam/` | Signing shops: page, agent network, catalog, Pages Functions |
| `sites/shop-corner/` | The shop without signing |
| `shop-site/`, `shop-server/` | Shared shop page code and the shop server (offers, reservations) |
| `shared/` | Code for the browser, Pages Functions and Node: canonical JSON, offer signing and check, ranking rule, explanation guard |
| `worker/` | API Worker: ledger (HTTP, MCP, A2A) and model proxy, D1 migrations |
| `vendor/agentic-web/` | The reference runtime from the contest repository, pinned to commit `295c757`, without changes |
| `tests/` | Unit, HTTP and Playwright tests |

## License

[Apache License 2.0](LICENSE).
