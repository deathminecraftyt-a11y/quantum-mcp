// Signed tokens: base64url(JSON payload) + "." + base64url(HMAC-SHA256).
// The signature (keyed by QUANTUM_MCP_SECRET) proves integrity; single use,
// rotation and revocation are enforced by the persistent store (store.js),
// keyed by hashes of the payload ids. Payloads never contain passwords or
// upstream session tokens.
import { createHmac, createHash, randomUUID, timingSafeEqual } from "node:crypto";

export const b64url = (buf) =>
  Buffer.from(buf).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export const b64urlDecode = (str) =>
  Buffer.from(str.replaceAll("-", "+").replaceAll("_", "/"), "base64");

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 8192;
const CLOCK_SKEW_SEC = 60;

function hmac(secret, data) {
  return createHmac("sha256", secret).update(data).digest();
}

/** Keyed hash of an identifier, for store/rate-limit keys (never raw ids). */
export function hashId(secret, value) {
  return createHmac("sha256", secret).update(String(value)).digest("hex");
}

/** Sign a payload. `exp`/`iat` are epoch seconds; caller sets them. */
export function sign(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(hmac(secret, body))}`;
}

/**
 * Verify signature and claims. Returns the payload, or null when the token
 * is malformed, tampered with, of the wrong `typ`, expired, issued in the
 * future, or (when required) missing/mismatching `exp`, `iss` or `aud`.
 */
export function verify(token, secret, { typ, nowSec, requireExp = false, iss, aud } = {}) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!B64URL_RE.test(body) || !B64URL_RE.test(signature)) return null;
  const given = b64urlDecode(signature);
  const expected = hmac(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(b64urlDecode(body).toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (typ && payload.typ !== typ) return null;
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  if (requireExp && typeof payload.exp !== "number") return null;
  if (typeof payload.exp === "number" && payload.exp <= now) return null;
  if (typeof payload.iat === "number" && payload.iat > now + CLOCK_SKEW_SEC) return null;
  if (typeof payload.exp === "number" && typeof payload.iat === "number" && payload.exp <= payload.iat) return null;
  if (iss !== undefined && payload.iss !== iss) return null;
  if (aud !== undefined && payload.aud !== aud) return null;
  return payload;
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge. */
export function pkceMatches(verifier, challenge) {
  if (typeof verifier !== "string" || typeof challenge !== "string") return false;
  if (verifier.length < 43 || verifier.length > 128) return false;
  if (!/^[A-Za-z0-9\-._~]+$/.test(verifier)) return false;
  const computed = b64url(createHash("sha256").update(verifier).digest());
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A valid S256 code_challenge is exactly 43 base64url characters. */
export const isValidCodeChallenge = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export const newId = () => randomUUID();
