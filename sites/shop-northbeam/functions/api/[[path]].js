// Northbeam Electronics business endpoints: /api/items, /api/offers, /api/offers/:ref, /api/reservations.
import { routeApi } from "../../../../shop-server/handlers.js";

export const onRequest = ({ request, env }) => routeApi(request, env);
