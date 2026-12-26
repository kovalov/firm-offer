# Firm Offer Shop Kit

Add firm offers to your own shop in five steps.

A firm offer is a promise that your shop signs before the buyer pays: this item is in stock, at this price, delivered to this city by this date, and the promise is valid until this time. Any program can check the signature with your public key. No model takes part in the check.

This kit uses the reference code of this repository. The format is in [OFFER.md](OFFER.md). The two demo shops Volta Audio and Northbeam Electronics are built with this kit. Use them as working examples:

| Shop | Live site | Source |
|---|---|---|
| Volta Audio | https://voltaudio-shop.pages.dev | [`sites/shop-volta/`](sites/shop-volta/) |
| Northbeam Electronics | https://northbeam-electronics.pages.dev | [`sites/shop-northbeam/`](sites/shop-northbeam/) |

## What you need

- A shop site on its own HTTPS origin.
- A server that knows your live stock. The reference server runs as Cloudflare Pages Functions with a D1 database. You can also port it to your own server: it is one file, [`shop-server/handlers.js`](shop-server/handlers.js).
- For step 4: an agent network that follows the [Worldwide Agentic Web MVP Profile](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md). Steps 1 to 3 work without it. The check page of step 5 reads offers through the bridge of step 4. A check in Node needs only steps 1 to 3.
- Node.js 22 or later.

## Step 1. Make a signing key

```bash
node scripts/gen-shop-key.mjs --print
```

The script prints one private Ed25519 key as a JWK. Keep it as a secret of your server, for example:

```bash
wrangler pages secret put OFFER_SIGNING_JWK
```

Never commit the private key. Never put it in a page.

## Step 2. Sign offers from live stock

The reference server gives these routes on your shop's origin:

| Route | What it does |
|---|---|
| `POST /api/offers { item_id, city }` | Reads the live stock of the item, signs an offer, stores it and returns `{ ref, kind }`. `kind` is `"offer"` or `"out_of_stock"`. The stock does not change |
| `GET /api/offers/<ref>` | Returns the signed offer (the envelope), or `404 {"found": false}` |
| `GET /api/items?q=<words>` | Searches the catalog |

To use the reference server:

1. Make the D1 tables from [`shop-server/schema.sql`](shop-server/schema.sql). The `items` table has the price in cents, the stock and the delivery days for each city.
2. Set the environment: `SHOP_ORIGIN` (your origin, for example `https://shop.example`), `OFFER_SIGNING_JWK` (the secret of step 1), `OFFER_TTL_MINUTES` (default 30). One visitor can ask for 30 offers a minute and 300 a day. `VISITOR_WRITES_PER_MINUTE` and `VISITOR_WRITES_PER_DAY` change these numbers. The server knows the visitor from the `CF-Connecting-IP` header of Cloudflare. Without this header all visitors share one count, so on another host set this header from your proxy.
3. Send `/api/*` to `routeApi`. In Cloudflare Pages, this is the file `functions/api/[[path]].js`. Change the import path to the place of `shop-server/` in your project:

```js
import { routeApi } from "../../shop-server/handlers.js";

export const onRequest = ({ request, env }) => routeApi(request, env);
```

The list of delivery cities is `CITIES` in `shop-server/handlers.js`. Change it for your shop.

To use your own server, call `signStatement(statement, privateJwk, "k1")` from [`shared/offer.js`](shared/offer.js). It refuses a statement that does not follow the format. The fields of the statement are in [OFFER.md, section 1](OFFER.md#1-the-statement).

## Step 3. Publish your public key

Serve your public key at one fixed address, with the header `Access-Control-Allow-Origin: *`:

```text
https://shop.example/.well-known/firm-offer-key.json
```

The reference server makes this file from the secret of step 1, without the private part. In Cloudflare Pages, this is the file `functions/.well-known/firm-offer-key.json.js`. Change the import path in the same way:

```js
import { handleKey } from "../../shop-server/handlers.js";

export const onRequestGet = ({ env }) => handleKey(env);
```

## Step 4. Let agents ask for offers

Give your agent network three read actions. Share them through the action bridge, so that other agentic websites can call them:

| Action | What it does |
|---|---|
| `find_items { query }` | Searches your catalog |
| `request_offer { product, city }` | Finds the item by its exact name, signs a new offer and returns `{ ref, kind }`. Without an exact name, it signs nothing and returns `{ kind: "near_items", items }` |
| `get_offer { ref }` | Returns the signed offer |

The definitions are in [`shop-site/signing/offer-actions.js`](shop-site/signing/offer-actions.js). The bridge registers them with `callerOrigins: ["*"]` in [`shop-site/signing/bridge/bridge-actions.js`](shop-site/signing/bridge/bridge-actions.js). The actions only read. Any visitor can get a signed offer, so any site can call them.

Tell your agent to return only the offer code, never a price or a date. The Volta Audio agent ([`sites/shop-volta/src/volta_audio.hocon`](sites/shop-volta/src/volta_audio.hocon)) has these rules:

```text
2. Call website_request_offer with the product words and the delivery city from the request.
5. Write the offer code as the last line, in this format: OFFER: <ref>.
- Do not state a price or a delivery date. The signed offer gives them.
```

The caller's page code then reads the signed offer with `get_offer` and checks it. The model carries only the code, so the model cannot change the price or the date.

## Step 5. Check your shop

Open the page "Check your shop" and type the address of your shop:

```text
https://firm-offer.pages.dev/check-shop.html?shop=https://shop.example
```

The page starts after you click "Check the shop". It checks five things and says what to fix:

| Check | What must work |
|---|---|
| Public key | `/.well-known/firm-offer-key.json` answers 200 without a redirect, has the CORS header and has a usable Ed25519 key. It has no private key |
| Action bridge | `/bridge/action-bridge.html` answers in a frame of another site |
| Offer actions | The bridge shares `request_offer` and `get_offer` as read actions. Without `find_items`, the page shows a note |
| Sample offer | The shop gives an offer code, and `get_offer` returns the offer |
| Signature | The key signed this offer, for your shop, the item and the city of the request. The offer did not expire |

The page asks for one to three sample offers. It takes the first items of your catalog and the first city that `request_offer` names, or the item and the city that you type. It makes no reservation and writes nothing to the ledger. Your server stores the sample offers as any other offer. The page does not test your agent, your reservation window or your signed reservation answers.

### Check one offer

Open the check page with a link to one of your offers:

```text
https://firm-offer.pages.dev/verify.html?offer=https://shop.example/api/offers/<ref>
```

The page reads the offer through your bridge (`get_offer`) and your key from your own origin. For a shop that is not one of the Firm Offer demo shops, the page first shows which site it will contact and waits for a click. The result is "Confirmed", "Out of stock" or "Not confirmed" with the reason.

You can also check an offer in Node. See [OFFER.md, section 10](OFFER.md#10-check-an-offer-yourself).

## Optional: sign your reservation answers

The Firm Offer ledger sets the outcome of a promise from your signed answer to a reservation: a reservation before the offer expires gives "kept", a refusal before it expires gives "broken". Sign the answer with the same key and in the same envelope as your offers. See [OFFER.md, "Signed reservation answers"](OFFER.md#signed-reservation-answers) and `handleReserve` in `shop-server/handlers.js`.

## Optional: report your deliveries

After a delivery, sign the day when the item arrived with `signDelivery` in `shared/offer.js` and send it from your server to `POST https://firm-offer.pages.dev/ledger/deliveries`. The ledger compares it with the date that you promised: on time or late. It always says that the shop reported the date. If the answer is 429, send the same report again after the seconds in `Retry-After`. See [OFFER.md, "Signed delivery reports"](OFFER.md#signed-delivery-reports).

## What a signature does not prove

A valid signature proves which site made the promise and what the promise was. It does not prove that you keep it. An offer is not a reservation: if you sign more offers than you have units, you can break promises, and the ledger shows it. See [OFFER.md, section 11](OFFER.md#11-what-a-signature-does-not-prove).

## Limits of this kit

- The format is version 1, a draft. It can change.
- The comparison site at https://firm-offer.pages.dev asks a fixed list of demo shops. Your shop does not appear in its table. The check page, the format and the bridge actions work for any shop.
- The reference server prices in EUR and stores offers in D1.
