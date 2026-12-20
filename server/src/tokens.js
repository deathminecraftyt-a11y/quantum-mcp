// Stateless signed tokens: base64url(JSON payload) + "." + base64url(HMAC-SHA256).
// No database: the signature (keyed by QUANTUM_MCP_SECRET) is the only proof.
// Payloads never contain passwords or upstream session tokens.
import { createHmac, createHash, randomUUID, timingSafeEqual } from "node:crypto";

export const b64url = (buf) =>
  Buffer.from(buf).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export const b64urlDecode = (str) =>
  Buffer.from(str.replaceAll("-", "+").replaceAll("_", "/"), "base64");

function hmac(secret, data) {
  return createHmac("sha256", secret).update(data).digest();
}

/** Sign a payload. `exp`/`iat` are epoch seconds; caller sets them. */
export function sign(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(hmac(secret, body))}`;
}

/**
 * Verify signature and expiry. Returns the payload, or null when the token
 * is malformed, tampered with, of the wrong `typ`, or expired.
 */
export function verify(token, secret, { typ, nowSec } = {}) {
  if (typeof token !== "string") return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const given = b64urlDecode(token.slice(dot + 1));
  const expected = hmac(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(b64urlDecode(body).toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  if (typ && payload.typ !== typ) return null;
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp === "number" && payload.exp <= now) return null;
  return payload;
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge. */
export function pkceMatches(verifier, challenge) {
  if (typeof verifier !== "string" || typeof challenge !== "string") return false;
  if (verifier.length < 43 || verifier.length > 128) return false;
  const computed = b64url(createHash("sha256").update(verifier).digest());
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const newId = () => randomUUID();
