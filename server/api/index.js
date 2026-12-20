// Vercel serverless handler: every route is rewritten here (see vercel.json).
import { createApp } from "../src/app.js";

const app = createApp();
const MAX_BODY = 256 * 1024;

export default async function handler(req, res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "invalid_request", error_description: "corps trop volumineux" }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  }
  try {
    const result = await app.handle({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString("utf8"),
      remoteAddress: req.socket?.remoteAddress ?? null,
    });
    res.writeHead(result.status, result.headers);
    res.end(result.body);
  } catch (err) {
    // Never log request bodies (they may contain the Quantum password).
    console.error("quantum-mcp error:", err?.name ?? "unknown");
    res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "server_error" }));
  }
}
