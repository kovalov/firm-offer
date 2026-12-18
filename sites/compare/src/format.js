// Format the prices, dates and times of a signed offer for the page. The result table, the
// ledger window and the "Signature verified" disclosure use the same formats.

/**
 * Format a price in minor units, such as 18900 EUR, as "€189.00".
 */
export function formatPrice({ amount_minor, currency }) {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(amount_minor / 100);
}

export function formatDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

export function formatTime(isoTime) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(isoTime));
}
