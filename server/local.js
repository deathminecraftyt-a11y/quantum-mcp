// Local development server: `QUANTUM_MCP_SECRET=... npm start` (port 8787).
import { createServer } from "node:http";
import { createApp } from "./src/app.js";

const app = createApp();
const port = Number(process.env.PORT ?? 8787);

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const result = await app.handle({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    });
    res.writeHead(result.status, result.headers);
    res.end(result.body);
  } catch (err) {
    // Never log request bodies (they may contain the Quantum password).
    console.error("quantum-mcp error:", err?.name ?? "unknown");
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "server_error" }));
  }
}).listen(port, () => console.log(`quantum-mcp local: http://localhost:${port}/mcp`));
