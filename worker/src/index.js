// The firm-offer-api Worker. Tasks 14 and 16 add the ledger and the model proxy.
// Until then, every request gets 404.

export default {
  async fetch() {
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
