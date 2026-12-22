// The signed answers of shops that are not in the public ledger yet.
//
// A buyer can reserve an offer first and record the promise later. Until the ledger has the
// shop's signed answer, the page keeps it together with the signed offer, because the ledger
// needs both. sessionStorage keeps them after a reload of the tab. The browser removes them
// when the tab closes, and no other site can read them. The signed offer has the delivery
// city of the buyer, so the page removes each pair as soon as the ledger took the answer or
// refused it for good, or when the ledger would refuse it as too old.
//
// Nothing here checks a signature: the ledger checks both signatures itself.

const STORAGE_KEY = "firm-offer:waiting-answers";
// The ledger takes an expired offer with a signed answer for 24 hours (LATE_RECORD_MS in
// worker/src/ledger.js).
const LATE_RECORD_MS = 24 * 60 * 60_000;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isTime = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** Return true when a stored entry has every field that the page shows or sends. */
function isEntry(entry) {
  const offer = entry?.envelope?.statement;
  const answer = entry?.answer?.statement;
  return (
    typeof entry?.shopName === "string" &&
    isObject(offer) && isObject(answer) &&
    typeof offer.shop === "string" && typeof offer.ref === "string" &&
    offer.shop === answer.shop && offer.ref === answer.ref &&
    typeof offer.item?.title === "string" && typeof offer.item.id === "string" &&
    Number.isSafeInteger(offer.price?.amount_minor) && typeof offer.price.currency === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(offer.delivery_date) &&
    isTime(offer.issued_at) && isTime(offer.expires_at) && isTime(answer.answered_at)
  );
}

/**
 * Return true when the ledger can still take this offer with this answer: the offer is
 * valid, or the shop gave an answer with an outcome in time and the offer expired less than
 * 24 hours ago. A "duplicate" refusal gives no outcome.
 */
export function canRecord({ envelope, answer }, now = Date.now()) {
  const expires = Date.parse(envelope.statement.expires_at);
  if (now < expires) return true;
  const { kind, reason, answered_at: answeredAt } = answer.statement;
  if (kind === "reservation_refused" && reason === "duplicate") return false;
  return Date.parse(answeredAt) < expires && now < expires + LATE_RECORD_MS;
}

export function offerKey(shop, ref) {
  return `${shop} ${ref}`;
}

/**
 * Open the store of waiting answers.
 *
 * getStorage: returns the Storage to use. A browser can refuse it, and it can be full: the
 *   store then works in memory only, as long as the page is open.
 * Return { has, get, add, remove, entries }. An entry is { shopName, envelope, answer }.
 */
export function openWaitingAnswers(getStorage = () => globalThis.sessionStorage) {
  const waiting = new Map();

  function save() {
    try {
      if (waiting.size === 0) getStorage().removeItem(STORAGE_KEY);
      else getStorage().setItem(STORAGE_KEY, JSON.stringify([...waiting.values()]));
    } catch (error) {
      console.warn("The browser did not store the signed answers", error);
    }
  }

  function remove(key) {
    if (waiting.delete(key)) save();
  }

  function add(entry) {
    const { shop, ref } = entry.envelope.statement;
    waiting.set(offerKey(shop, ref), entry);
    save();
  }

  /** Return the entries that the ledger can still take, and forget the others. */
  function entries(now = Date.now()) {
    for (const [key, entry] of waiting) if (!canRecord(entry, now)) remove(key);
    return [...waiting.values()];
  }

  try {
    const stored = JSON.parse(getStorage().getItem(STORAGE_KEY) ?? "[]");
    for (const entry of Array.isArray(stored) ? stored : []) {
      if (isEntry(entry)) waiting.set(offerKey(entry.envelope.statement.shop, entry.envelope.statement.ref), entry);
    }
  } catch (error) {
    console.warn("The stored signed answers are not readable", error);
  }
  entries();

  return { has: (key) => waiting.has(key), get: (key) => waiting.get(key), add, remove, entries };
}
