// Local development server: `QUANTUM_MCP_SECRET=<32+ chars> npm start`
// Binds loopback by default; set HOST explicitly to expose it (and put a
// trusted reverse proxy + QUANTUM_MCP_BASE_URL in front when you do).
import { createServer } from "node:http";
import { createApp } from "./src/app.js";

const app = createApp();
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const MAX_BODY = 256 * 1024;

createServer(async (req, res) => {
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
}).listen(port, host, () => console.log(`quantum-mcp local: http://${host}:${port}/mcp (store: ${app.storeKind})`));
