/**
 * Scope helpers.
 *
 * A scope is a plain string such as "tools:read" or "quantum:write".
 * A granted scope may be:
 *   - "*"             -> grants everything
 *   - "quantum:*"     -> grants every scope starting with "quantum:"
 *   - "quantum:full"  -> grants every "quantum:*" scope (read + write,
 *                        all services)
 *   - "quantum:<service>:write" -> also grants "quantum:<service>:read"
 *                        (write implies read of the same service only)
 *   - an exact string -> grants only itself
 */

export function normalizeScopes(scopes) {
  if (scopes == null) return [];
  const list = typeof scopes === "string" ? scopes.split(/[\s,]+/) : scopes;
  if (!Array.isArray(list)) {
    throw new TypeError("scopes must be a string or an array of strings");
  }
  const out = [];
  for (const scope of list) {
    if (typeof scope !== "string") {
      throw new TypeError("every scope must be a string");
    }
    const trimmed = scope.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

export function scopeGrants(grantedScope, requiredScope) {
  if (typeof grantedScope !== "string" || typeof requiredScope !== "string") return false;
  if (grantedScope === "*") return true;
  if (grantedScope === requiredScope) return true;
  if (grantedScope === "quantum:full") return requiredScope.startsWith("quantum:");
  const write = /^quantum:([a-z]+):write$/.exec(grantedScope);
  if (write && requiredScope === `quantum:${write[1]}:read`) return true;
  if (grantedScope.endsWith(":*")) {
    return requiredScope.startsWith(grantedScope.slice(0, -1));
  }
  return false;
}

/** True when `granted` covers every scope in `required`. */
export function hasAllScopes(granted, required) {
  const grantedList = normalizeScopes(granted);
  return normalizeScopes(required).every((req) =>
    grantedList.some((grant) => scopeGrants(grant, req)),
  );
}

/** Explicit opt-in public tool (no scope needed). Absence = fail-closed. */
export function isPublicTool(tool) {
  if (!tool || typeof tool !== "object") return false;
  if (tool.public === true) return true;
  const m = tool.metadata;
  return Boolean(m && typeof m === "object" && m.public === true);
}

/** The required scopes a tool declares, accepting common aliases. */
export function requiredScopesOf(tool) {
  if (!tool || typeof tool !== "object") return [];
  if (tool.requiredScopes != null) return normalizeScopes(tool.requiredScopes);
  if (tool.scopes != null) return normalizeScopes(tool.scopes);
  if (tool.scope != null) return normalizeScopes(tool.scope);
  // The ../protocol registry keeps only known definition fields plus a
  // free-form `metadata` bag, so scopes round-trip through metadata there.
  const metadata = tool.metadata;
  if (metadata && typeof metadata === "object") {
    if (metadata.requiredScopes != null) {
      return normalizeScopes(metadata.requiredScopes);
    }
    if (metadata.scopes != null) return normalizeScopes(metadata.scopes);
  }
  return [];
}
