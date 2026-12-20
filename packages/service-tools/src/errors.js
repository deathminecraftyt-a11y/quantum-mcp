/** Erreur typée d'outil de service : code stable, jamais de secret dedans. */
export class ServiceToolError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "ServiceToolError";
    this.code = code;
    this.expose = true; // message conçu sûr (aucun secret) : affichable au client MCP
    if (details !== undefined) this.details = details;
  }
}

export const ErrorCodes = Object.freeze({
  AUTH_REQUIRED: "AUTH_REQUIRED",
  FORBIDDEN_SCOPE: "FORBIDDEN_SCOPE",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  NOT_FOUND: "NOT_FOUND",
  RATE_LIMITED: "RATE_LIMITED",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  SOURCE_UNAVAILABLE: "SOURCE_UNAVAILABLE",
  TIMEOUT: "TIMEOUT",
  UPSTREAM_ERROR: "UPSTREAM_ERROR",
});
