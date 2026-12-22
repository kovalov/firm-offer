// Volta Audio business endpoints: /api/items, /api/offers, /api/offers/:ref, /api/offer-options,
// /api/offers/:ref/options, /api/reservations, /api/demo/stock and /api/demo/delivery ("Shop owner (demo)").
import { routeApi } from "../../../../shop-server/handlers.js";
import { DEMO_ITEMS } from "../../demo-items.js";

// The delivery options rule of this shop. Express is faster and costs more. Economy is
// slower and costs less. Prices are in minor units (cents).
const DELIVERY_OPTIONS = { express: { daysDelta: -2, priceDeltaMinor: 2000 }, economy: { daysDelta: 5, priceDeltaMinor: -1500 } };

export const onRequest = ({ request, env, waitUntil }) =>
  routeApi(request, env, { deliveryOptions: DELIVERY_OPTIONS, demoItems: DEMO_ITEMS, waitUntil: (promise) => waitUntil(promise) });
