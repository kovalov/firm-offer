// Forward one request of the comparison site to the firm-offer-api Worker.
//
// The Worker gets the request without changes: the method, the URL with its path and query,
// the headers and the body stream. So the Worker sees the visitor's Origin header (CORS) and
// the visitor's CF-Connecting-IP header (the daily limit of the model proxy), and a streamed
// reply of the model proxy reaches the visitor as a stream. The Worker reads only the path of
// the URL, so the host of the comparison site in the URL does not change its answer.
//
// The functions in functions/ use this handler only for the API paths of the Worker.

export function onRequest({ request, env }) {
  return env.API.fetch(request);
}
