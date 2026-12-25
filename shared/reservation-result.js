// Read the result of a reservation. The signed answer of the shop decides, not its plain words.
//
// The bridge of the shop returns { reserved, reservation_id } or { ok: false, reason }, and
// "answer" when the shop signed one (OFFER.md, section 8). A shop can leave the answer out, so
// a missing answer is not an error: the page then says that the shop signed nothing.
//
// This module runs in the browser and in Node.

import { verifyAnswer } from "./offer.js";

// The refusals that break the promise of a valid offer. "duplicate" and "expired" do not.
const BROKEN = new Set(["out_of_stock", "not_found"]);

/**
 * Return the state of a reservation for the page.
 *
 * result: the result of reserveOffer (reserve.js).
 * offer: { shop, ref, keys }. keys is the JWK Set that verified the offer.
 * Return { status: "reserved", reservation_id, signed } or { status: <reason>, refused? }.
 * signed is true only when the shop signed this reservation. refused is given only for a signed
 * refusal of this offer that breaks the promise. This function never throws.
 */
export async function reservationState(result, { shop, ref, keys }) {
  const checked = result.answer ? await verifyAnswer(result.answer, { expectedShop: shop, keys }) : null;
  const answer = checked?.state === "answered" && checked.statement.ref === ref ? checked.statement : null;
  if (answer?.kind === "reservation_refused") {
    return BROKEN.has(answer.reason) ? { status: answer.reason, refused: answer.reason } : { status: answer.reason };
  }
  if (!result.reserved) return { status: result.reason };
  return { status: "reserved", reservation_id: result.reservation_id, signed: answer?.reservation_id === result.reservation_id };
}
