// Northbeam Electronics public signing key, with "Access-Control-Allow-Origin: *".
import { handleKey } from "../../../../shop-server/handlers.js";

export const onRequestGet = ({ env }) => handleKey(env);
