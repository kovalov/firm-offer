// The fields of a signed offer that the Worker keeps or returns.
//
// A shop can add other fields to its statement, also inside item, price and alternative. The
// ledger is public and nobody can delete an entry from its hash chain, so the Worker copies
// only the fields of the offer contract (OFFER.md).

const ITEM_FIELDS = ["id", "title"];
const INNER_FIELDS = { item: ITEM_FIELDS, price: ["amount_minor", "currency"], alternative: ITEM_FIELDS };

function pick(value, fields) {
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]]));
}

/**
 * Return a copy of a verified statement with only the named fields. item, price and
 * alternative keep only the fields of the contract, or stay null.
 */
export function contractFields(statement, fields) {
  const copy = pick(statement, fields);
  for (const [name, inner] of Object.entries(INNER_FIELDS)) {
    if (copy[name]) copy[name] = pick(copy[name], inner);
  }
  return copy;
}
