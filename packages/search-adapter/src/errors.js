/**
 * Erreurs typées de l'adaptateur. Chaque erreur porte un `code` stable
 * (consommable par le serveur MCP) et des `details` sérialisables.
 * Aucun secret (texte tapé, mot de passe, numéro de carte) n'y transite.
 */

export class SearchAdapterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

/** La capacité demandée n'existe pas (ou plus) côté host : dégradation gracieuse. */
export class CapabilityUnavailableError extends SearchAdapterError {
  constructor(capability, { hostVersion = null, reason = 'missing' } = {}) {
    super(
      'CAPABILITY_UNAVAILABLE',
      `Capacité « ${capability} » indisponible sur ce host Quantum-Search` +
        (hostVersion != null ? ` (version host ${hostVersion})` : '') +
        '. Les autres capacités restent utilisables.',
      { capability, hostVersion, reason, degraded: true },
    );
    this.capability = capability;
  }
}

/** Action interdite par la politique de sécurité (privé / mot de passe / paiement). Non contournable par approbation. */
export class PolicyBlockedError extends SearchAdapterError {
  constructor(reason, message, details = {}) {
    super('POLICY_BLOCKED', message, { reason, ...details });
    this.reason = reason;
  }
}

/** Approbation refusée, absente ou expirée pour une action mutante. */
export class ApprovalError extends SearchAdapterError {
  constructor(reason, message, details = {}) {
    super('APPROVAL_DENIED', message, { reason, ...details });
    this.reason = reason;
  }
}

/** Entrée invalide fournie par l'appelant (URL, sélecteur, texte…). */
export class ValidationError extends SearchAdapterError {
  constructor(message, details = {}) {
    super('VALIDATION_ERROR', message, details);
  }
}
