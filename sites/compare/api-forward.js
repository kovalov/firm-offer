// Forward one request of the comparison site to the firm-offer-api Worker.
//
// The Worker gets the method, the URL with its path and query, the body stream and the
// headers. So the Worker sees the visitor's Origin header (CORS) and the visitor's
// CF-Connecting-IP header (the daily limit of the model proxy). A streamed reply of the
// model proxy reaches the visitor as a stream. The Worker reads only the path of the URL,
// so the host of the comparison site in the URL does not change its answer.
//
// The forward removes the Cookie header. The runtime keeps the visitor's own model key in a
// cookie on this origin (runtime/byok.js, Path=/), and the browser sends it with each request
// to this origin. The Worker uses no cookies, so the key must not go to it.
//
// The functions in functions/ use this handler only for the API paths of the Worker.

export function onRequest({ request, env }) {
  const headers = new Headers(request.headers);
  headers.delete("Cookie");
  return env.API.fetch(new Request(request, { headers }));
}
