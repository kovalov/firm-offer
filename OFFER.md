# The Firm Offer format

Version 1. Status: draft, December 2026.

A firm offer is a statement that a shop signs before the buyer pays:

> I have this item in stock. I sell it at this price. I deliver it to this city by this date. This promise is valid until this time.

Any program can check the signature with the shop's public key. A language model does not take part in the check. This file describes the statement, the signature, the public key and the check. A shop can add firm offers to its own site with this file and the reference code.

The reference code is in this repository:

| File | What it does |
|---|---|
| [`shared/canonical-json.js`](shared/canonical-json.js) | Writes the canonical JSON text that the shop signs |
| [`shared/offer.js`](shared/offer.js) | `signStatement` signs a statement. `verifyEnvelope` checks a signed offer |
| [`shared/ref.js`](shared/ref.js) | Makes and reads offer codes |
| [`shared/offer-verify.js`](shared/offer-verify.js) | Reads an offer link or a pasted offer and checks it. The check page uses it |
| [`shop-server/handlers.js`](shop-server/handlers.js) | The server of a signing shop: signs offers from live stock and serves them |

The words MUST, MUST NOT, SHOULD and MAY have the meaning of [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## 1. The statement

A statement is a JSON object with these fields:

| Field | Type | Value |
|---|---|---|
| `v` | number | `1` |
| `kind` | string | `"offer"`: the item is in stock. `"out_of_stock"`: the shop says that it has no stock |
| `ref` | string | The offer code: 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`. The shop makes it at random |
| `shop` | string | The shop's origin, for example `"https://voltaudio-shop.pages.dev"`. No path and no trailing slash |
| `item` | object | `{ "id": string, "title": string }`. Both strings are not empty |
| `city` | string | The delivery city that the buyer gave. Not empty |
| `price` | object or null | For `"offer"`: `{ "amount_minor": integer > 0, "currency": "EUR" }`. The amount is in minor units (cents). The currency is three capital letters (ISO 4217). For `"out_of_stock"`: `null` |
| `delivery_date` | string or null | For `"offer"`: the date by which the shop delivers, `YYYY-MM-DD`. It MUST NOT be before the day of `issued_at` in the time zone UTC-12. For `"out_of_stock"`: `null` |
| `issued_at` | string | The time of the signature, UTC: `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DDTHH:MM:SS.mmmZ` |
| `expires_at` | string | The end of the promise, in the same form. It MUST be later than `issued_at` |
| `alternative` | object or null | Another item that the shop suggests, `{ "id", "title" }`, or `null` |

A shop MAY add other fields. A checker ignores them. The ledger does not keep them. The names `set` and `terms` are reserved: a shop MUST NOT use them for other data.

Two optional fields mark one offer of a set of delivery options:

| Field | Type | Meaning |
|---|---|---|
| `set` | string | The `ref` of the standard offer of the set, in the same alphabet as `ref`. The standard offer has its own `ref` here |
| `terms` | string | `"express"`, `"standard"` or `"economy"` |

The rules for these two fields:

1. A statement has both fields or neither field. A statement without them stays valid.
2. Only a statement of kind `"offer"` can have them.
3. `null` is not a valid value for either field.
4. A statement that breaks one of these rules fails with `bad_signature`, also when the signature is correct.

Each offer of a set is a full offer with its own `ref` and its own signature. A buyer can record or reserve any one of them as a normal offer.

A statement of kind `"offer"` is a promise. It is not a reservation: the shop does not hold a unit for the buyer. If the item sells out while the offer is valid, the shop broke its promise.

The reference shop signs each offer for 30 minutes.

An offer does not change after the shop signs it. The signature covers each field, so nobody can change a signed offer. A shop MUST NOT sign another item, city, price, delivery date or `expires_at` with the same `ref`. For new terms or a later end, the shop signs a new offer with a new `ref`. The first offer stays valid until its own `expires_at`, and the shop MUST NOT withdraw it. A signature alone does not show that a shop signed other terms with the same `ref`.

A shop signs an offer once. The statement has no status. What happens later is in other signed statements that name the `ref` of the offer: the answer to a reservation and the delivery report (section 8). So an old copy of an offer never shows an old status.

The ledger keeps the first statement that it records for a `ref`, and only that statement decides the outcome.

## 2. Canonical JSON

The shop signs the canonical JSON text of the statement, not the text that it sends. The canonical text is the JSON Canonicalization Scheme of [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785), so you can use an RFC 8785 library. For a statement, it comes to these rules:

1. The keys of each object are sorted by UTF-16 code unit.
2. The text has no spaces and no line breaks outside strings.
3. Strings and numbers are written as `JSON.stringify` writes them.
4. Numbers MUST be finite. A statement has only integers.
5. A string MUST NOT have a lone surrogate. Such a statement fails with `bad_signature`.

The canonical text of the test statement in section 9:

```text
{"alternative":null,"city":"Kyiv","delivery_date":"2027-01-12","expires_at":"2027-01-10T10:30:00.000Z","issued_at":"2027-01-10T10:00:00.000Z","item":{"id":"sx-200","title":"Sonar SX-200"},"kind":"offer","price":{"amount_minor":18900,"currency":"EUR"},"ref":"7KQ2MXRA","shop":"https://shop.example","v":1}
```

## 3. The signature and the envelope

The shop signs the UTF-8 bytes of the canonical text with Ed25519 ([RFC 8032](https://www.rfc-editor.org/rfc/rfc8032)). The signature has 64 bytes. It is written in base64url without padding: 86 characters.

The shop sends the statement in an envelope:

```json
{ "statement": { "v": 1, "kind": "offer", "...": "..." }, "signature": "<86 characters>", "kid": "k1" }
```

`kid` names the key in the shop's key file.

The envelope MUST NOT be larger than 6 KB (6,144 bytes), counted as UTF-8 text from `JSON.stringify`. The ledger refuses a request over 8 KB with `payload_too_large`, and the request can also have the shop's signed answer to a reservation. A shop that wants to sign long terms can sign a link to them. The page [Check your shop](https://firm-offer.pages.dev/check-shop.html) tests the size. The check of section 6 has no size limit.

## 4. The public key

The shop publishes its public keys as a JWK Set ([RFC 7517](https://www.rfc-editor.org/rfc/rfc7517)) at one fixed address on its own origin:

```text
<shop origin>/.well-known/firm-offer-key.json
```

```json
{ "keys": [{ "kid": "k1", "kty": "OKP", "crv": "Ed25519", "x": "<32 bytes, base64url>" }] }
```

The response MUST have the header `Access-Control-Allow-Origin: *`, so a page on another site can read it. The key file MUST NOT contain the private part `d`.

The address MUST give the key file itself, not a redirect (section 6, step 3).

To change a key, add the new key with a new `kid`. Keep the old key in the file until 24 hours after the last offer that it signed expired. The ledger takes late records in that time (section 8). An answer or a report that the old key signed needs the old key until the ledger has it. For reports the ledger can use the key file that it read up to one minute ago.

A shop that moves to a new origin signs its new offers with the new origin in `shop`. Its old offers, and the answers and delivery reports for them, still name the old origin. So keep the key file at the old origin, without a redirect, for the same time. Keep it also until you sent the last delivery report for these offers.

The origin is the identity of the shop. A shop SHOULD NOT give up an origin that its offers name, for example a domain or a `*.pages.dev` name that another shop can take. An old offer then fails at the new owner, but only when the new owner does not publish the old public key too. The risk in the ledger does not end with the offers:

- The ledger counts by origin, so the new owner gets the record of the old shop.
- The ledger reads the key that the origin serves now. If the new owner knows the `ref` of an old offer, it can sign an answer or a report for that offer.

The ledger does not read the key file of the demo shops that sign. It uses a stored copy (section 8), so a new key of such a shop also needs a new copy there.

## 5. How to get an offer

A signing shop gives each offer at the offer link:

```text
GET <shop origin>/api/offers/<ref>
```

The answer is the envelope, or `404 {"found": false}`. The reference shop sends no CORS header on this route, so a page on another origin cannot read it. A program outside a browser can.

An agent site of the [Open Agentic Web](https://github.com/cognizant-ai-labs/agentic-web) runtime gives two read actions through its action bridge:

- `request_offer { product, city }` finds the item by its exact name, signs a new offer from live stock and returns `{ ref, kind }`. It changes no stock. When no item has exactly this name, it signs nothing and returns `{ kind: "near_items", items }`. When no item matches the words, it returns `ok: false` and the reason.
- `get_offer { ref }` returns the envelope, or `{ "found": false }`. The reference shop lets any origin call it (`callerOrigins: ["*"]`).

The comparison page and the check page read offers only through `get_offer` of the shop's bridge. A shop that has only the GET route can be checked in Node (section 10), but not on these pages.

The comparison site never takes an offer from a model's text. The model carries only the short `ref`. The page reads the envelope from the shop's bridge itself.

## 6. How to check an offer

The checker knows which shop it asked: the expected shop origin. Do these steps in this order. The first step that fails gives the reason.

1. If there is no envelope, or the shop answered `found: false`, the reason is `offer_not_found`.
2. `statement` MUST be an object, `kid` a string, `signature` strict base64url of 64 bytes. If not, the reason is `bad_signature`.
3. Read the key file from the expected shop origin. Take the first key with the same `kid`. It MUST have `kty: "OKP"`, `crv: "Ed25519"` and an `x` of 32 bytes. If there is no key with this `kid`, or the first one is of another type, the reason is `key_unavailable`. So a shop MUST give each key its own `kid`. The checker MUST NOT follow a redirect of the key file: a redirect also gives `key_unavailable`.
4. Check the Ed25519 signature over the canonical text of `statement`. If it fails, the reason is `bad_signature`.
5. Check the fields of section 1. If a field is wrong, the reason is `bad_signature`: the shop signed a statement that is not a valid offer.
6. `statement.shop` MUST be equal to the expected shop origin. If not, the reason is `wrong_shop`.
7. The current time MUST be before `expires_at`. If not, the reason is `expired`.
8. `issued_at` MUST NOT be more than 5 minutes after the current time. If it is, the reason is `not_yet_valid`: the shop signed the offer with a time in the future. The 5 minutes allow for a small difference between two clocks.
9. For `"offer"`, `delivery_date` MUST NOT be before the day of `issued_at` in the time zone UTC-12. If it is, the reason is `delivery_before_offer`: the signature is correct, but the promise cannot be true. `verifyEnvelope` in `shared/offer.js` does steps 1 to 8. `deliveryBeforeOffer` in the same file does this step. The ledger does not do this step. It has its own rule for the delivery date (section 8).

If every step passes, the state is `confirmed` for `"offer"` and `out_of_stock` for `"out_of_stock"`. Use only the data of the signed text after the check.

Step 3 takes the key from the origin that you expected, not from a field of the statement. If you got a signed offer from an unknown source, use `statement.shop` as the expected origin, but only when it is an `https` origin. (A check page that runs on your own computer also accepts a shop on plain `http` on your computer, for local tests.) The key then comes from that site, so only that site can sign for it. If `statement.shop` is not such an origin, the reason is `wrong_shop`, and the checker sends no request.

Two rules follow from this:

1. A checker MUST NOT take a key, or the address of a key, from the envelope or from an extra field of the statement. The envelope has only the `kid`. The address of the key file is always the fixed address of section 4 on the shop's origin.
2. The signed field `shop` names the shop, and step 6 compares it. Without it, a site could show an offer of another shop as its own. One origin is one shop: this format cannot tell apart two sellers on the same origin.

If you know the Universal Commerce Protocol (UCP): `shop` has the role of `profile_urls` in the [discussion of signed quotes](https://github.com/Universal-Commerce-Protocol/ucp/issues/929). `profile_urls` is a proposal there: a list of the profile addresses that a quote is valid for. It also covers a business with more than one address and a host that signs for many sellers. This format has one origin for each shop and does not use the list.

A valid signature proves which site signed the offer. It does not prove that you can trust that site. The check page says so for a site that is not one of the Firm Offer shops.

## 7. Three states

The comparison page gives each shop one of three states:

| State | Meaning |
|---|---|
| `confirmed` | The shop signed an offer for this item, price, city and date, and the offer is valid now |
| `out_of_stock` | The shop signed a statement that it has no stock |
| `unconfirmed` | There is no valid signed offer for this request. The reason says why |

The reasons of section 6, and ten reasons of the comparison page:

| Reason | Meaning |
|---|---|
| `shop_unreachable` | The shop did not answer |
| `no_offer_ref` | The shop's agent gave no offer code |
| `not_sold` | The shop's agent gave no offer code, and the shop's own catalog search (`find_items`) has no item that matches the product of the buyer's form. The shop does not sign this answer |
| `too_many_requests` | The shop's code refused to sign: its action returned `ok: false` with this `code` |
| `city_mismatch` | The signature is correct, but the offer is for another delivery city than the buyer asked for |
| `item_mismatch` | The signature is correct, but the signed item does not match the product of the buyer's form |
| `currency_mismatch` | The signature is correct, but the price is not in EUR. The page compares only prices in EUR, so the buyer cannot record this offer from the page |
| `not_asked` | The assistant did not ask this shop, and the buyer sent the request with the form |
| `consent_declined` | The buyer did not allow the page to ask this shop |
| `skipped_by_runtime` | The runtime did not call the shop, for example because of its call limit |

After a confirmed offer, the shop can sign a refusal to reserve it (section 8). When the reason is `out_of_stock` or `not_found`, the page shows "Confirmed, then refused" and puts the row under the good offers. The buyer can still record the promise.

`unconfirmed` is not an accusation. It means only that the page cannot show a promise.

## 8. The promise ledger

The comparison site keeps an open ledger of promises.

- `POST /ledger/promises { "envelope": … }` adds a promise. The server checks the signature itself, with the key from the shop's origin. For the demo shops that sign, the server uses a stored copy of their public keys (`SHOP_KEYS` in `worker/wrangler.toml`). It accepts only a valid offer of kind `"offer"`, with an `issued_at` at most 5 minutes in the future. If `issued_at` is later, the error is `bad_offer_time`. If the delivery date is over in every time zone and the request has no answer that gives an outcome, the error is `delivery_date_passed`. For an expired offer, see "Late records" below. It does not keep `city` or the fields that a shop added.
- When the ledger already has a promise with this `shop` and `ref`, the reply has `"duplicate": true` and the `id` of the first record. When the new statement has another item, price, delivery date or `expires_at`, the reply also has `"other_terms": true`. The terms of the first record do not change. Another item means another `item.id`: a new title or `alternative` is not a difference. Another `issued_at` is not a difference too, but it can matter later: the ledger refuses a `reservation` from more than 5 minutes before the `issued_at` that it recorded. A refusal has no such limit. The ledger does not keep `city`, `set`, `terms` and the fields that a shop added, so it does not compare them.
- `GET /ledger/promises?shop=<origin>` gives the shop's counts and its latest promises. Any site can read it.
- The same data is available over MCP (`/mcp`) and A2A (`/a2a`). The MCP server also has the tool `verify_offer`: it does the check of section 6 on an envelope that you send, and adds nothing to the ledger.

### Signed reservation answers

A shop signs its answer to a reservation with the same key and in the same envelope as its offers:

```json
{ "v": 1, "kind": "reservation", "ref": "<offer ref>", "shop": "<shop origin>", "reservation_id": "<id>", "answered_at": "<time>" }
{ "v": 1, "kind": "reservation_refused", "ref": "<offer ref>", "shop": "<shop origin>", "reason": "not_found | out_of_stock | expired | duplicate", "answered_at": "<time>" }
```

The ledger finds the promise by `shop` and `ref` and checks the signature with that shop's key. It sets the stock outcome from the answer:

- `reservation` before `expires_at`: the promise is `kept`.
- `reservation_refused` before `expires_at`, with a reason other than `duplicate`: the promise is `broken`.
- An answer at or after `expires_at`, or a `duplicate` refusal, gives no outcome.
- A signed `broken` is final. A `broken` with an earlier `answered_at` replaces a `kept`.

`verifyAnswer` in `shared/offer.js` checks an answer envelope. The ledger route is `POST /ledger/answers { answer }`.

### Late records

A buyer can reserve in time and record the promise later. So `POST /ledger/promises { "envelope": …, "answer": … }` also takes the shop's signed answer to a reservation of this offer. When the answer gives an outcome by the rules above, the ledger sets it in the same request, and the reply also has `outcome` and `changed`.

The ledger accepts an expired offer only when all of these are true. If not, the error is `expired`.

- The answer has a valid signature of the same shop and the same `ref`.
- `answered_at` is before `expires_at`. For a `reservation`, it is also at most 5 minutes before `issued_at`.
- The answer gives an outcome, so it is not a `duplicate` refusal.
- The offer expired less than 24 hours ago.

Limits: a shop that answers `duplicate` or does not sign a refusal gets no outcome, not `broken`. The shop sets `answered_at` with its own clock. Anybody can ask for more offers than a shop has units, and a shop can reserve its own offers. Seeded demo outcomes are counted apart from signed ones.

### Signed delivery reports

After the delivery, a shop can sign the day when the item arrived, with the same key and in the same envelope as its offers:

```json
{ "v": 1, "kind": "delivery_report", "ref": "<offer ref>", "shop": "<shop origin>", "delivered_on": "<YYYY-MM-DD>", "source": "shop", "reported_at": "<time>" }
```

The statement MUST have exactly these fields. The server of the shop sends it to `POST /ledger/deliveries { "report": … }`. The ledger finds the promise by `shop` and `ref`, checks the signature with that shop's key, and compares `delivered_on` with the promised `delivery_date`:

- `delivered_on` on or before `delivery_date`: `on_time`. After it: `late`.
- `delivered_on` MUST NOT be before the day of the offer, and MUST NOT be a day that did not start yet in any time zone.
- The first report is final. A second report changes nothing.
- A report does not change the stock outcome. A promise with a report is not overdue.
- `source` is `"shop"`. The value `"demo-owner"` is only for the demo items of the ledger: a visitor of the demo shop chose the day, and the day can be in the future.

The answer is `201` for a new report and `200` when the ledger already has one: `{ "id", "seq", "delivered_on", "result", "changed" }`. The errors are `promise_not_found` (404), `too_many_requests` (429, with `Retry-After`: the ledger reads the key file of a shop at most once a minute for reports. This error comes while it reads the file, after it could not read it, and when the file did not have the key of this report. Send the report again after that time, at most 60 seconds), and with status 422 `bad_signature`, `key_unavailable`, `not_a_signed_promise`, `wrong_source`, `bad_report_time` and `bad_delivery_date`. `verifyDelivery` in `shared/offer.js` checks a report envelope.

Limits: the delivery date is the word of the shop. No buyer and no carrier confirms it. A shop can report a false day, or report only the deliveries that were on time.

## 9. Test vector

Use this vector to test a signer or a checker. The key is a test key. Never use it for a real shop.

The private test key:

<!-- test-vector:private-key -->
```json
{ "kty": "OKP", "crv": "Ed25519", "x": "2Lk8q-Q3o2OgTDZsoxd2eLd2_6_BRtjgf28pccbRO80", "d": "uiqTdn-JxytGxgZS33wYp7bB95hZFxHE93ExxOr3KpQ" }
```

The key file of `https://shop.example`:

<!-- test-vector:keys -->
```json
{ "keys": [{ "kid": "k1", "kty": "OKP", "crv": "Ed25519", "x": "2Lk8q-Q3o2OgTDZsoxd2eLd2_6_BRtjgf28pccbRO80" }] }
```

The envelope. Ed25519 signatures are deterministic, so your signer MUST give the same `signature` for this statement and this key:

<!-- test-vector:envelope -->
```json
{
  "statement": {
    "v": 1,
    "kind": "offer",
    "ref": "7KQ2MXRA",
    "shop": "https://shop.example",
    "item": { "id": "sx-200", "title": "Sonar SX-200" },
    "price": { "amount_minor": 18900, "currency": "EUR" },
    "city": "Kyiv",
    "delivery_date": "2027-01-12",
    "issued_at": "2027-01-10T10:00:00.000Z",
    "expires_at": "2027-01-10T10:30:00.000Z",
    "alternative": null
  },
  "signature": "0ENWVdqAGQKAKFU-Ju1vwAIcYxccCMDAZeAjOs0xP55qvEG7e5uNKO8JKnJnSEPZhRnYcPxnztNa_FrdFeX7AQ",
  "kid": "k1"
}
```

Expected results with the expected shop `https://shop.example`:

| Change | Time of the check | Result |
|---|---|---|
| None | `2027-01-10T10:05:00Z` | `confirmed` |
| None | `2027-01-10T10:30:00Z` | `unconfirmed`, `expired` |
| `price.amount_minor` is `17900` | `2027-01-10T10:05:00Z` | `unconfirmed`, `bad_signature` |
| Expected shop `https://other.example`, same key file | `2027-01-10T10:05:00Z` | `unconfirmed`, `wrong_shop` |

The test `tests/unit/offer-spec.test.js` checks this vector against the reference code.

## 10. Check an offer yourself

On the web: open the check page of the comparison site and paste an offer link or a signed offer.

```text
https://firm-offer.pages.dev/verify.html?offer=<offer link>
```

The page uses `verifyEnvelope` of the comparison site. It reads the offer through the shop's bridge (`get_offer`) and the key from the shop's own site, and sends nothing else. A link to the check page starts the check at once only for a Firm Offer shop. For another site, the page shows which site it will contact and waits for a click. The deployed page checks only shops on `https`.

In Node 22 or later:

```js
import { deliveryBeforeOffer, verifyEnvelope } from "./shared/offer.js";

const shop = "https://voltaudio-shop.pages.dev";
const envelope = await (await fetch(`${shop}/api/offers/<ref>`)).json();
const keys = await (await fetch(`${shop}/.well-known/firm-offer-key.json`, { redirect: "error" })).json();
const result = await verifyEnvelope(envelope, { expectedShop: shop, keys, now: new Date() });
// Step 9 of section 6.
const impossible = result.state === "confirmed" && deliveryBeforeOffer(result.statement);
console.log(impossible ? { state: "unconfirmed", reason: "delivery_before_offer" } : result);
```

## 11. What a signature does not prove

- A valid signature proves who made the promise and what the promise was. It does not prove that the shop keeps it. The ledger records what happened after the promise.
- An offer is not a reservation. A shop that signs more offers than it has units can break promises.
- The statement has no buyer identity. Anybody can ask a shop for an offer.
- A signed delivery report proves only that the shop reported this day. It does not prove that the item arrived on it.
- In the contest, the shops and their delivery dates are demo data.
