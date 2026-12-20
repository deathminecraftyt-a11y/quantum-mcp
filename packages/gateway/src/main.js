#!/usr/bin/env node
/**
 * CLI entry point. Configuration parsing and the production fail-closed
 * rule live in ./config.js (unit-tested).
 *
 * Environment:
 *   PORT                      listen port (default 8787; Render injects it)
 *   HOST                      listen host (default 127.0.0.1, 0.0.0.0 on Render)
 *   NODE_ENV=production       requires QUANTUM_GATEWAY_TOKEN (fail-closed)
 *   QUANTUM_GATEWAY_TOKEN     operator bearer token; /mcp requires it.
 *                             Never logged, never committed.
 *   QUANTUM_GATEWAY_SCOPES    comma-separated scopes for that token, or
 *                             for anonymous callers in local dev only
 *   QUANTUM_GATEWAY_RATE_MAX  max /mcp requests per minute per caller
 *                             (default 120)
 */
import { parseGatewayEnv } from "./config.js";
import { createGateway } from "./gateway.js";
import { registerGatewayStatusTool } from "./status-tool.js";

let config;
try {
  config = parseGatewayEnv(process.env);
} catch (error) {
  console.error(`[quantum-mcp-gateway] ${error.message}`);
  process.exit(2);
}
const { port, host, token, scopes, rateMax } = config;

const gateway = await createGateway({
  tokens: token ? { [token]: { subject: "operator", scopes } } : undefined,
  defaultScopes: token ? [] : scopes,
  rateLimit: { windowMs: 60_000, max: rateMax },
});
registerGatewayStatusTool(gateway);

const address = await gateway.listen(port, host);
console.log(
  `[quantum-mcp-gateway] listening on http://${host}:${address.port} ` +
    `(registry: ${gateway.registrySource}, auth: ${token ? "bearer token" : "anonymous (local dev)"})`,
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await gateway.close();
    process.exit(0);
  });
}
