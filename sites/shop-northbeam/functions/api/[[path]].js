// Northbeam Electronics business endpoints: /api/items, /api/offers, /api/offers/:ref, /api/offer-options,
// /api/offers/:ref/options, /api/reservations.
import { routeApi } from "../../../../shop-server/handlers.js";

// The delivery options rule of this shop. Express is faster and costs more. Economy is
// slower and costs less. Prices are in minor units (cents).
const DELIVERY_OPTIONS = { express: { daysDelta: -1, priceDeltaMinor: 1200 }, economy: { daysDelta: 4, priceDeltaMinor: -1000 } };

export const onRequest = ({ request, env }) => routeApi(request, env, { deliveryOptions: DELIVERY_OPTIONS });
