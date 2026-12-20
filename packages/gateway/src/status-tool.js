import { GATEWAY_NAME, GATEWAY_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./gateway.js";

/**
 * Built-in `gateway.status` tool: the one tool the gateway itself owns.
 *
 * It lets an operator (and later, a freshly connected MCP client) prove
 * the full path — auth, initialize, tools/list, tools/call — before any
 * Quantum service (hub, chat, search…) is wired in. It exposes only what
 * the public /health and /version endpoints already expose, so it needs
 * no scope beyond being authenticated where auth is configured.
 */
export function registerGatewayStatusTool(gateway) {
  if (gateway.registry.get("gateway.status")) return gateway;
  const startedAt = Date.now();
  gateway.registry.register({
    name: "gateway.status",
    description:
      "État de la passerelle MCP Quantum : version, versions de protocole " +
      "supportées, source du registre et nombre d'outils enregistrés.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    public: true,
    outputSchema: { type: "object", additionalProperties: true },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: () => ({
      status: "ok",
      name: GATEWAY_NAME,
      version: GATEWAY_VERSION,
      protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      registrySource: gateway.registrySource,
      toolsRegistered: gateway.registry.list().length,
      uptimeMs: Date.now() - startedAt,
    }),
  });
  return gateway;
}
