// Catalogue modèles Quantum + mapping honnête des noms amont.
//
// Deux vocabulaires coexistent et ne doivent jamais être confondus :
//  - le catalogue maison Quantum (nano, zenith-4.2, k3-pro, ultra, astra),
//    seuls ids acceptés par chat.conversation_create / chat.message_send ;
//  - les ids fournisseur renvoyés par Quantum Chat (LibreChat) dans les
//    conversations et /api/models (ex. "meta/muse-ember-1.1:free",
//    "openrouter/free") : ce sont les modèles OpenRouter réellement
//    utilisés, PAS des ids du catalogue maison.
//
// Aucune correspondance fournisseur -> maison n'est connue/vérifiée côté
// MCP : on n'en invente donc aucune. Un id amont qui n'est pas déjà un id
// maison donne quantum_model/model = null, model_kind =
// "upstream_provider", et l'id brut reste visible dans upstream_model.

export const QUANTUM_MODEL_CATALOGUE = Object.freeze([
  Object.freeze({ id: "nano", name: "Nano", default: false }),
  Object.freeze({ id: "zenith-4.2", name: "Zénith 4.2", default: true }),
  Object.freeze({ id: "k3-pro", name: "K3 Pro", default: false }),
  Object.freeze({ id: "ultra", name: "Ultra", default: false }),
  Object.freeze({ id: "astra", name: "Astra", default: false }),
]);

export const QUANTUM_MODEL_IDS = Object.freeze(QUANTUM_MODEL_CATALOGUE.map((m) => m.id));

const HOUSE_IDS = new Set(QUANTUM_MODEL_IDS);

/** Id maison si `raw` en est un (exact), sinon null. Aucun alias deviné. */
export function quantumModelId(raw) {
  return typeof raw === "string" && HOUSE_IDS.has(raw) ? raw : null;
}

/**
 * Normalise un nom de modèle venu de l'amont (conversation, /api/models).
 * -> { model, upstream_model, model_kind }
 *    model          id maison, ou null si l'amont parle fournisseur
 *    upstream_model id brut amont (tronqué), ou null si absent/illisible
 *    model_kind     "quantum_catalogue" | "upstream_provider" | "unknown"
 */
export function describeUpstreamModel(raw) {
  const upstream = typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 80) : null;
  if (!upstream) return { model: null, upstream_model: null, model_kind: "unknown" };
  const house = quantumModelId(upstream);
  return house
    ? { model: house, upstream_model: upstream, model_kind: "quantum_catalogue" }
    : { model: null, upstream_model: upstream, model_kind: "upstream_provider" };
}

/** Entrées catalogue au format chat.models_list (repli statique honnête). */
export function staticCatalogueModels() {
  return QUANTUM_MODEL_CATALOGUE.map((m) => ({
    endpoint: "quantum",
    model: m.id,
    name: m.name,
    default: m.default,
    quantum_model: m.id,
    upstream_model: null,
    model_kind: "quantum_catalogue",
  }));
}
