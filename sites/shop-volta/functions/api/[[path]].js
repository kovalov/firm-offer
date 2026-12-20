// Volta Audio business endpoints: /api/items, /api/offers, /api/offers/:ref, /api/reservations
// and /api/demo/stock ("Shop owner (demo)").
import { routeApi } from "../../../../shop-server/handlers.js";
import { DEMO_ITEMS } from "../../demo-items.js";

export const onRequest = ({ request, env, waitUntil }) =>
  routeApi(request, env, { demoItems: DEMO_ITEMS, waitUntil: (promise) => waitUntil(promise) });
