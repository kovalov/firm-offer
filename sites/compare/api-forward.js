// Forward one request of the comparison site to the firm-offer-api Worker.
//
// The Worker gets the method, the URL with its path and query, the body stream and the
// headers. So the Worker sees the visitor's Origin header (CORS) and the visitor's
// CF-Connecting-IP header (the daily limit of the model proxy). A streamed reply of the
// model proxy reaches the visitor as a stream. The Worker reads only the path of the URL,
// so the host of the comparison site in the URL does not change its answer.
//
// The forward removes the Cookie header in every environment. On local hosts (localhost,
// 127.0.0.1, ::1) the runtime also keeps the visitor's own model key in a cookie
// (runtime/byok.js, Path=/), and a browser can send that cookie to this origin. The Worker
// uses no cookies, so no cookie must go to it.
//
// Without the binding API (for example after a deploy from another folder than
// sites/compare), the forward answers 503 in plain text, which the runtime shows as it is.
//
// The functions in functions/ use this handler only for the API paths of the Worker.

export function onRequest({ request, env }) {
  if (!env.API) {
    return new Response("The API of this site is not available. Try again later.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const headers = new Headers(request.headers);
  headers.delete("Cookie");
  return env.API.fetch(new Request(request, { headers }));
}
