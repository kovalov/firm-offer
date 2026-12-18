// The "Signature verified" disclosure on a confirmed row of the result table.
//
// The page checked the shop's signature before it showed the row (offer-resolver.js). The
// disclosure shows the result of that check: the terms that the shop signed, the key that
// passed the check (its kid, its RFC 7638 thumbprint and the shop's key file) and the time
// of the check. The key comes from the check itself, never from a second key request.
// It uses a native <details> element, so it opens with the keyboard and with a screen reader
// without page code. Text from a shop goes into the page as text, never as HTML.

import { formatDate, formatPrice, formatTime } from "./results-table.js";
import { offerLink } from "./shared/offer-verify.js";

function link(href, text) {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = text;
  return a;
}

function pair(list, label, name, content) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.dataset.field = name;
  if (typeof content === "string") dd.textContent = content;
  else dd.append(content);
  list.append(dt, dd);
}

/**
 * Make the disclosure for one confirmed row.
 *
 * row: a ranked row of results-table.js. row.shop is the shop origin; the row has ref,
 *   statement, key ({ kid, thumbprint, url }) and verifiedAt (ISO time).
 * now: the time in milliseconds, to show whether the offer expired.
 * open: true to draw the disclosure open, for a row whose disclosure was open before.
 * Return a <details class="trust-badge"> element.
 */
export function trustBadge(row, { now = Date.now(), open = false } = {}) {
  const { statement, key } = row;
  const details = document.createElement("details");
  details.className = "trust-badge";
  details.dataset.ref = row.ref;
  details.open = open;
  details.dataset.expiresAt = statement.expires_at;

  const summary = document.createElement("summary");
  summary.textContent = "Signature verified";

  const list = document.createElement("dl");
  pair(list, "Item", "item", statement.item.title);
  pair(list, "Price", "price", formatPrice(statement.price));
  pair(list, "Delivery date", "delivery_date", formatDate(statement.delivery_date));
  pair(list, "City", "city", statement.city);
  pair(list, "Offer", "expires_at", "");
  pair(list, "Key", "kid", key.kid);
  pair(list, "Fingerprint", "thumbprint", key.thumbprint);
  pair(list, "Key file", "key_url", link(key.url, new URL(key.url).pathname));
  pair(list, "Checked at", "verified_at", formatTime(row.verifiedAt));
  const check = new URL("verify.html", location.href);
  check.search = "";
  check.hash = "";
  check.searchParams.set("offer", offerLink(row.shop, row.ref));
  pair(list, "Check again", "verify", link(check.href, "Check it yourself"));

  details.append(summary, list);
  markBadgeExpiry(details, now);
  return details;
}

/**
 * Write whether the offer of this disclosure expired. A reserved row stays confirmed after
 * its offer expires, so the countdown of the table calls this on each tick.
 */
export function markBadgeExpiry(details, now = Date.now()) {
  const expiresAt = details.dataset.expiresAt;
  const expired = Date.parse(expiresAt) <= now;
  const until = formatTime(expiresAt);
  const target = details.querySelector('[data-field="expires_at"]');
  if (target) target.textContent = expired ? `Expired at ${until}` : `Valid until ${until}`;
  if (expired) details.dataset.expired = "true";
  else delete details.dataset.expired;
}
