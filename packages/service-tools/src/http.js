import { ErrorCodes, ServiceToolError } from "./errors.js";

const SECRET_PARAM = /(token|secret|password|api[_-]?key|authorization|cookie)/i;

/**
 * Valide une URL de source : HTTPS obligatoire (http toléré uniquement en
 * localhost pour les tests), aucun identifiant ni paramètre secret dans
 * l'URL. Ce package ne transporte aucun secret : les sources sont
 * publiques/gratuites, ou l'hôte injecte un fetcher déjà authentifié.
 */
export function validateSourceUrl(raw, label = "source") {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ServiceToolError(ErrorCodes.INVALID_ARGUMENT, `${label}: URL invalide`);
  }
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new ServiceToolError(ErrorCodes.INVALID_ARGUMENT, `${label}: HTTPS requis`);
  }
  if (url.username || url.password) {
    throw new ServiceToolError(ErrorCodes.INVALID_ARGUMENT, `${label}: identifiants interdits dans l'URL`);
  }
  for (const key of url.searchParams.keys()) {
    if (SECRET_PARAM.test(key)) {
      throw new ServiceToolError(ErrorCodes.INVALID_ARGUMENT, `${label}: paramètre secret interdit (${key})`);
    }
  }
  url.hash = "";
  return url;
}

/**
 * GET borné : timeout, taille max, cache TTL, même origine que la base
 * (une redirection hors origine est refusée), aucun en-tête d'auth.
 */
export function createHttpClient({
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  maxBytes = 1_048_576,
  cacheTtlMs = 60_000,
  now = () => Date.now(),
  userAgent = "quantum-mcp-service-tools/0.1 (+lecture seule, sans secret)",
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetchImpl must be a function");
  }
  const cache = new Map();

  async function getText(url, { accept = "application/json, text/plain, text/html", cacheTtl = cacheTtlMs } = {}) {
    const target = validateSourceUrl(String(url));
    const key = target.href;
    const hit = cache.get(key);
    if (hit && cacheTtl > 0 && now() - hit.at < cacheTtl) return hit.value;

    let response;
    try {
      response = await fetchImpl(target.href, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept, "user-agent": userAgent },
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new ServiceToolError(ErrorCodes.TIMEOUT, `Délai dépassé (${timeoutMs} ms) : ${target.origin}`);
      }
      throw new ServiceToolError(ErrorCodes.SOURCE_UNAVAILABLE, `Source injoignable : ${target.origin}`);
    }

    // Redirection hors origine = refus (anti-SSRF / anti-détournement).
    if (response.url) {
      const finalUrl = validateSourceUrl(response.url);
      if (finalUrl.origin !== target.origin) {
        throw new ServiceToolError(ErrorCodes.UPSTREAM_ERROR, `Redirection hors origine refusée : ${target.origin}`);
      }
    }
    if (response.status === 401 || response.status === 403) {
      throw new ServiceToolError(
        ErrorCodes.AUTH_REQUIRED,
        `Source protégée (HTTP ${response.status}) : compte Quantum lié requis, aucun secret n'est transporté par ce package`,
        { status: response.status, origin: target.origin },
      );
    }
    if (response.status === 404) {
      throw new ServiceToolError(ErrorCodes.NOT_FOUND, `Introuvable : ${target.pathname}`, { status: 404 });
    }
    if (!response.ok) {
      throw new ServiceToolError(ErrorCodes.UPSTREAM_ERROR, `HTTP ${response.status} : ${target.origin}${target.pathname}`, {
        status: response.status,
      });
    }
    const declared = Number(response.headers?.get?.("content-length") ?? 0);
    if (declared > maxBytes) {
      throw new ServiceToolError(ErrorCodes.RESPONSE_TOO_LARGE, `Réponse trop grande (> ${maxBytes} octets)`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new ServiceToolError(ErrorCodes.RESPONSE_TOO_LARGE, `Réponse trop grande (> ${maxBytes} octets)`);
    }
    const value = buffer.toString("utf8");
    if (cacheTtl > 0) cache.set(key, { at: now(), value });
    return value;
  }

  async function getJson(url, options) {
    const text = await getText(url, { accept: "application/json", ...options });
    try {
      return JSON.parse(text);
    } catch {
      throw new ServiceToolError(ErrorCodes.UPSTREAM_ERROR, "Réponse JSON illisible de la source");
    }
  }

  return { getText, getJson, clearCache: () => cache.clear() };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const n = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    if (body.startsWith("#")) {
      const n = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** Extraction texte prudente d'une page HTML publique (scripts/styles ôtés). */
export function htmlToText(html, maxChars = 12_000) {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();
  const description = decodeEntities(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1] ??
      /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i.exec(html)?.[1] ??
      "",
  ).trim();
  const text = decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  return { title, description, text: text.slice(0, maxChars), truncated: text.length > maxChars };
}
