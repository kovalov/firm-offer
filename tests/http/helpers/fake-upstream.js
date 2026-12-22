// A fake OpenAI-format model router for the HTTP tests of the model proxy.
//
// It records every request and answers with a server-sent event (SSE) stream. The text
// of the last message controls the answer:
//   "net-error"   the server closes the socket and sends no reply.
//   "status:<n>"  the server answers with HTTP status <n> and a JSON error.
//   "silent"      the server reads the request and sends nothing until release().
//   "hold"        the server sends the first chunk, then waits for release().
//   "hold-end"    the server sends the whole reply with the usage, then waits for release()
//                 before [DONE].
//   "cost:<usd>"  the usage chunk has cost_usd "<usd>". The default is "0.000487".
//   "cut"         the stream closes after the first chunk: no finish reason, usage or [DONE].
//   "cut-error"   as "cut", with an error object as the last event.
//   "length"      the finish reason is "length", as when the reply reaches max_tokens.
// The usage chunk is sent only when the request has stream_options.include_usage = true,
// as Otari does. The usage line is sent in two writes, so a reader must join the parts.

import http from "node:http";

export async function startFakeUpstream() {
  const requests = [];
  const holds = [];
  const sockets = new Set();

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });

    const last = String(body?.messages?.at(-1)?.content ?? "");
    if (last === "net-error") {
      req.socket.destroy();
      return;
    }
    if (last === "silent") await new Promise((resolve) => holds.push(resolve));
    const status = /^status:(\d{3})$/.exec(last);
    if (status) {
      res.writeHead(Number(status[1]), { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fake upstream error" } }));
      return;
    }
    const cost = /^cost:([\d.]+)$/.exec(last)?.[1] ?? "0.000487";

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const event = (object) => `data: ${JSON.stringify(object)}\n\n`;
    res.write(event({ choices: [{ index: 0, delta: { role: "assistant", content: "first" } }] }));
    if (last === "hold") {
      await new Promise((resolve) => holds.push(resolve));
    }
    if (last === "cut" || last === "cut-error") {
      res.end(last === "cut-error" ? event({ error: { message: "fake provider detail" } }) : undefined);
      return;
    }
    const finishReason = last === "length" ? "length" : "stop";
    res.write(event({ choices: [{ index: 0, delta: { content: " second" }, finish_reason: finishReason }] }));
    if (body?.stream_options?.include_usage === true) {
      const usage = event({
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost_usd: cost },
      });
      const half = Math.floor(usage.length / 2);
      res.write(usage.slice(0, half));
      await new Promise((resolve) => setTimeout(resolve, 20));
      res.write(usage.slice(half));
    }
    if (last === "hold-end") await new Promise((resolve) => holds.push(resolve));
    res.end("data: [DONE]\n\n");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1`,
    requests,
    /** Let every held reply continue. */
    release() {
      for (const resolve of holds.splice(0)) resolve();
    },
    async stop() {
      for (const resolve of holds.splice(0)) resolve();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
