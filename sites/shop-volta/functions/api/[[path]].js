// Volta Audio business endpoints: /api/items, /api/offers, /api/offers/:ref.
import { routeApi } from "../../../../shop-server/handlers.js";

export const onRequest = ({ request, env }) => routeApi(request, env);
