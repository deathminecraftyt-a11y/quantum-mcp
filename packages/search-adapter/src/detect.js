/**
 * Feature detection de l'interface host Quantum-Search.
 *
 * Principe : on ne croit ni le numéro de version ni le manifeste déclaré ;
 * on sonde les fonctions réellement présentes, à chaque appel (résolution
 * paresseuse). Ainsi, une mise à jour du navigateur qui supprime ou renomme
 * une capacité dégrade proprement l'adaptateur au lieu de le casser, et un
 * host futur inconnu reste utilisable pour les capacités reconnues.
 *
 * Formes de host reconnues (interface minimale, découplée) :
 *   v1 (plat)      : listTabs / readPage / screenshot / navigate / click / typeText
 *   v2 (namespaces): tabs.list / page.read / page.screenshot / page.navigate /
 *                    page.click / page.type, + describe() ou capabilities()
 *   futur          : toute combinaison des formes ci-dessus + champs inconnus
 *                    (ignorés), version majeure > 2 signalée mais tolérée,
 *                    manifeste tableau/Set/Map, version objet {major, minor},
 *                    getters qui jettent, manifeste async (ignoré proprement).
 */

export const ADAPTER_VERSION = '1.2.0';
export const SUPPORTED_HOST_MAJORS = Object.freeze([1, 2]);

/** Capacités cœur (contrat historique) : leur absence dégrade l'adaptateur. */
export const CORE_CAPABILITIES = Object.freeze([
  'tabs.list',
  'page.read',
  'page.screenshot',
  'page.navigate',
  'page.click',
  'page.type',
]);

/**
 * Capacités étendues (lot navigation directe 1.2.0) : un host ancien qui ne
 * les a pas n'est PAS dégradé — seuls ces outils répondent indisponible.
 * C'est ce qui permet à l'app de se mettre à jour sans casser le MCP, et
 * inversement.
 */
export const EXTENDED_CAPABILITIES = Object.freeze([
  'tabs.open',
  'tabs.close',
  'page.scroll',
  'page.search',
  'search.web',
  'bookmarks.list',
  'bookmarks.add',
  'bookmarks.remove',
  'history.list',
]);

export const CAPABILITIES = Object.freeze([...CORE_CAPABILITIES, ...EXTENDED_CAPABILITIES]);

/** Chemins candidats (par ordre de préférence) pour chaque capacité. */
const CANDIDATES = {
  'tabs.list': [['tabs', 'list'], ['listTabs'], ['getTabs'], ['tabs']],
  'page.read': [['page', 'read'], ['readPage'], ['read'], ['getPageContent']],
  'page.screenshot': [['page', 'screenshot'], ['screenshot'], ['captureScreenshot']],
  'page.navigate': [['page', 'navigate'], ['navigate'], ['loadUrl']],
  'page.click': [['page', 'click'], ['click'], ['tap']],
  'page.type': [['page', 'type'], ['typeText'], ['type'], ['inputText']],
  'tabs.open': [['tabs', 'open'], ['openTab'], ['newTab']],
  'tabs.close': [['tabs', 'close'], ['closeTab']],
  'page.scroll': [['page', 'scroll'], ['scrollPage'], ['scroll']],
  'page.search': [['page', 'search'], ['page', 'find'], ['findInPage'], ['searchInPage']],
  'search.web': [['search', 'web'], ['webSearch'], ['searchWeb']],
  'bookmarks.list': [['bookmarks', 'list'], ['listBookmarks'], ['getBookmarks']],
  'bookmarks.add': [['bookmarks', 'add'], ['addBookmark']],
  'bookmarks.remove': [['bookmarks', 'remove'], ['removeBookmark'], ['deleteBookmark']],
  'history.list': [['history', 'list'], ['history', 'search'], ['listHistory'], ['searchHistory']],
};

/** Lecture de propriété qui ne jette jamais (getter hostile d'un host futur). */
function safeGet(object, key) {
  try {
    return object?.[key];
  } catch {
    return undefined;
  }
}

function resolvePath(host, path) {
  let node = host;
  let parent = null;
  for (const key of path) {
    if (node == null || (typeof node !== 'object' && typeof node !== 'function')) {
      return null;
    }
    parent = node;
    node = safeGet(node, key);
  }
  return typeof node === 'function' ? { fn: node, thisArg: parent, via: path.join('.') } : null;
}

/** Résout la fonction host d'une capacité, ou null si absente. Jamais mis en cache. */
export function resolveCapability(host, capability) {
  for (const path of CANDIDATES[capability] ?? []) {
    const hit = resolvePath(host, path);
    if (hit) return hit;
  }
  return null;
}

function formatVersion(version) {
  if (version == null) return null;
  if (typeof version === 'object') {
    const major = safeGet(version, 'major');
    if (major == null) return null;
    const minor = safeGet(version, 'minor');
    const patch = safeGet(version, 'patch');
    return [major, minor ?? 0, patch ?? 0].join('.');
  }
  return version;
}

function parseMajor(version) {
  if (version == null) return null;
  if (typeof version === 'object') {
    const major = Number(safeGet(version, 'major'));
    return Number.isFinite(major) ? major : null;
  }
  const match = String(version).match(/(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * Manifeste déclaré par le host (optionnel) :
 * host.describe() / host.capabilities() / host.manifest ->
 * { version, capabilities } ou directement un tableau / Set / objet.
 * Synchrone uniquement : la détection ne doit jamais bloquer. Un manifeste
 * async est ignoré — et sa promesse est neutralisée pour qu'un rejet ne
 * devienne pas un crash (unhandled rejection) du processus hôte.
 */
function declaredManifest(host) {
  for (const name of ['describe', 'capabilities', 'manifest']) {
    const raw = safeGet(host, name);
    try {
      const value = typeof raw === 'function' ? raw.call(host) : raw;
      if (value && typeof value === 'object') {
        if (typeof safeGet(value, 'then') === 'function') {
          Promise.resolve(value).catch(() => {});
          continue;
        }
        return value;
      }
    } catch {
      // Un manifeste qui jette ne doit pas casser la détection.
    }
  }
  return null;
}

function declaredSet(manifest) {
  if (!manifest) return null;
  const caps = Array.isArray(manifest) || manifest instanceof Set || manifest instanceof Map
    ? manifest
    : safeGet(manifest, 'capabilities');
  if (Array.isArray(caps) || caps instanceof Set) {
    return new Set([...caps].filter((c) => typeof c === 'string'));
  }
  if (caps instanceof Map) {
    return new Set([...caps.entries()].filter(([, v]) => v).map(([k]) => k));
  }
  if (caps && typeof caps === 'object') {
    return new Set(Object.keys(caps).filter((k) => safeGet(caps, k)));
  }
  return null;
}

/**
 * Sonde complète du host.
 * @returns {{adapterVersion:string, hostVersion:(string|number|null),
 *   hostMajor:(number|null), supported:boolean, degraded:boolean,
 *   capabilities:Object<string,{available:boolean, via:(string|null), declared:(boolean|null)}>,
 *   missing:string[], warnings:string[]}}
 */
export function detectCapabilities(host, { lost = new Set() } = {}) {
  const warnings = [];
  const manifest = declaredManifest(host);
  const declared = declaredSet(manifest);

  const rawVersion =
    safeGet(host, 'version') ?? safeGet(host, 'apiVersion') ?? safeGet(host, 'hostVersion') ??
    safeGet(manifest, 'version') ?? safeGet(manifest, 'apiVersion') ?? null;
  const hostVersion = formatVersion(rawVersion);
  const hostMajor = parseMajor(rawVersion);
  const supported = hostMajor != null && SUPPORTED_HOST_MAJORS.includes(hostMajor);
  if (hostMajor == null) {
    warnings.push('Version du host inconnue : fonctionnement en mode détection seule.');
  } else if (!supported) {
    warnings.push(
      `Version majeure du host (${hostMajor}) non testée par l'adaptateur ${ADAPTER_VERSION} : ` +
      'seules les capacités reconnues seront utilisées.',
    );
  }

  const capabilities = {};
  const missing = [];
  const missingExtended = [];
  for (const capability of CAPABILITIES) {
    const hit = resolveCapability(host, capability);
    const isLost = lost.has(capability);
    const available = Boolean(hit) && !isLost;
    const isDeclared = declared ? declared.has(capability) : null;
    capabilities[capability] = {
      available,
      via: hit ? hit.via : null,
      declared: isDeclared,
    };
    if (!available) {
      (CORE_CAPABILITIES.includes(capability) ? missing : missingExtended).push(capability);
      if (isDeclared && !hit) {
        warnings.push(`Capacité « ${capability} » déclarée par le host mais fonction absente (mise à jour ?) : traitée comme indisponible.`);
      }
      if (isLost) {
        warnings.push(`Capacité « ${capability} » perdue en cours de session (le host l'a refusée) : traitée comme indisponible.`);
      }
    } else if (isDeclared === false) {
      warnings.push(`Capacité « ${capability} » présente mais non déclarée par le host : utilisée quand même (la fonction fait foi).`);
    }
  }

  return {
    adapterVersion: ADAPTER_VERSION,
    hostVersion,
    hostMajor,
    supported,
    degraded: missing.length > 0 || !supported,
    capabilities,
    missing,
    missingExtended,
    warnings,
  };
}

/**
 * Le host signale-t-il une capacité retirée / non implémentée ?
 * Volontairement strict : « element removed from DOM » est une erreur
 * ordinaire, pas une capacité disparue — elle ne doit pas marquer la
 * capacité comme perdue pour toute la session.
 */
export function isCapabilityGoneError(err) {
  if (!err) return false;
  if (typeof err === 'string') {
    return /^(ENOSYS|NOT_IMPLEMENTED|NOT_SUPPORTED|UNSUPPORTED|CAPABILITY_REMOVED)$/i.test(err.trim());
  }
  const code = String(safeGet(err, 'code') ?? '').toUpperCase();
  if (['ENOSYS', 'NOT_IMPLEMENTED', 'NOT_SUPPORTED', 'UNSUPPORTED', 'CAPABILITY_REMOVED'].includes(code)) {
    return true;
  }
  const message = String(safeGet(err, 'message') ?? '');
  return /not implemented|not supported|unsupported|no longer (available|supported)|capability (removed|unavailable|gone)|feature (removed|unavailable)|method (removed|not found)/i.test(message);
}
