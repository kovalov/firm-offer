// Log what a request asked for and why the Worker refused it. An HTTP status alone does not
// show this: many JSON-RPC errors go out with HTTP 200, and each 400 looks the same.
//
// Every event of a refusal has "refused" in its name, so one filter in the Worker logs finds
// them all. The events hold only fixed codes and short names. They never hold an address, a
// text of the visitor, an offer code or a signature.

const SHORT_NAME = /^[\w./:-]{1,60}$/;

export function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/** Return a name from a request, such as a method, or "other" when it is long or has odd characters. */
export function shortName(value) {
  return typeof value === "string" && SHORT_NAME.test(value) ? value : "other";
}

/** Read the JSON body of a reply and leave the reply unread. Return null for another body. */
async function bodyOf(response) {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

/**
 * Log one POST of a JSON-RPC endpoint: "<name>_call", or "<name>_refused" for an error.
 *
 * :param name: "a2a" or "mcp".
 * :param seen: What the handler read from the request, such as { method, version }. reason is a
 *   fixed word for a refusal without a JSON-RPC error code. note is a fixed word about a normal
 *   answer, and does not make it a refusal.
 * :param response: The reply. code is its JSON-RPC error code, or null.
 */
export async function logRpc(name, seen, response) {
  const code = (await bodyOf(response))?.error?.code ?? null;
  const refused = response.status >= 400 || code !== null || seen.reason !== undefined;
  log(`${name}_${refused ? "refused" : "call"}`, { ...seen, status: response.status, code });
}

/** Log a refusal of the ledger with the error code of its JSON body. */
export async function logLedgerRefusal(method, path, response) {
  if (response.status < 400) return;
  log("ledger_refused", { method: shortName(method), path, status: response.status, reason: (await bodyOf(response))?.error ?? null });
}
