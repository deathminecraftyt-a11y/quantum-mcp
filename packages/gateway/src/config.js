/**
 * Environment configuration for the gateway CLI (`main.js`).
 *
 * Pure and testable: takes an env object, returns validated settings or
 * throws an Error whose message is safe to print (never contains a token).
 *
 * Fail-closed rule: in production (`NODE_ENV=production`) or on Render
 * (`RENDER=true`), a bearer token is mandatory. A public gateway must
 * never start in anonymous mode because an env var was forgotten; the
 * process exits instead and the platform reports the failed deploy.
 * This operator token is a temporary pre-OAuth guard, not user auth:
 * the OAuth 2.1 + consent flow from the plan replaces it.
 */

const MIN_PRODUCTION_TOKEN_LENGTH = 16;

function parseInteger(raw, fallback, name, { min, max }) {
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`invalid ${name}: expected an integer between ${min} and ${max}`);
  }
  return value;
}

function parseScopes(raw) {
  return (raw ?? "")
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{port:number, host:string, token:string|null, scopes:string[],
 *   rateMax:number, production:boolean}}
 */
export function parseGatewayEnv(env = {}) {
  const production = env.NODE_ENV === "production" || env.RENDER === "true";

  const port = parseInteger(env.PORT, 8787, "PORT", { min: 0, max: 65535 });
  // Render (and most PaaS) route traffic to the container interface:
  // binding 127.0.0.1 there makes the service unreachable. Locally the
  // loopback default stays, so `npm start` never exposes the gateway
  // on the LAN by surprise.
  const host = env.HOST || (env.RENDER === "true" ? "0.0.0.0" : "127.0.0.1");
  const rateMax = parseInteger(env.QUANTUM_GATEWAY_RATE_MAX, 120, "QUANTUM_GATEWAY_RATE_MAX", {
    min: 1,
    max: 1_000_000,
  });
  const scopes = parseScopes(env.QUANTUM_GATEWAY_SCOPES);

  const token = env.QUANTUM_GATEWAY_TOKEN?.trim() || null;
  if (production && !token) {
    throw new Error(
      "QUANTUM_GATEWAY_TOKEN is required in production: refusing to start " +
        "a public gateway in anonymous mode. Set it in the host's environment " +
        "(Render blueprint generates one via generateValue) — never commit it.",
    );
  }
  if (production && token.length < MIN_PRODUCTION_TOKEN_LENGTH) {
    throw new Error(
      `QUANTUM_GATEWAY_TOKEN is too short for production (minimum ${MIN_PRODUCTION_TOKEN_LENGTH} characters)`,
    );
  }

  return { port, host, token, scopes, rateMax, production };
}
