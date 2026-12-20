// Vercel serverless handler: every route is rewritten here (see vercel.json).
import { createApp } from "../src/app.js";

const app = createApp();

export default async function handler(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  const result = await app.handle({ method: req.method, url: req.url, headers: req.headers, body });
  res.writeHead(result.status, result.headers);
  res.end(result.body);
}
