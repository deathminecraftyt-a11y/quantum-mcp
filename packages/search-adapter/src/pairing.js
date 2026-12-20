/**
 * Appairage Quantum Search <-> compte Quantum (côté MCP/adapter).
 *
 * Flux : l'utilisateur (connecté à son compte Quantum) demande un code
 * d'appairage ; il le scanne (QR) ou le tape dans l'app Quantum Search ;
 * l'app réclame le code une seule fois et reçoit un jeton d'appareil.
 * Règles : code court à usage unique, expiration courte, tentatives
 * limitées, secrets stockés HACHÉS uniquement (jamais en clair côté
 * serveur), comparaison à temps constant, révocation immédiate.
 * Le QR ne contient que l'URL de réclamation + le code éphémère : aucun
 * mot de passe, aucun jeton de compte.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PolicyBlockedError, ValidationError } from './errors.js';

export const PAIRING_PROTOCOL = 'quantum-search-pairing/1';
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans I/L/O/0/1 (lisible)
export const DEFAULT_PAIRING_TTL_MS = 10 * 60_000;
export const DEFAULT_MAX_ATTEMPTS = 5;

export function hashSecret(secret) {
  return createHash('sha256').update(String(secret)).digest('hex');
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

/** Code lisible type « K7QX-4MNP » (8 caractères, ~40 bits). */
export function generatePairingCode(random = randomBytes) {
  const bytes = random(8);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export function normalizePairingCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Contenu du QR affiché à l'utilisateur (à scanner dans l'app). */
export function pairingQrPayload({ claimUrl, code, accountLabel = null }) {
  if (!claimUrl || !code) throw new ValidationError('QR appairage : claimUrl et code requis.');
  let url;
  try { url = new URL(claimUrl); } catch { throw new ValidationError('QR appairage : claimUrl invalide.'); }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new PolicyBlockedError('pairing-insecure-url', 'Appairage refusé : URL de réclamation non HTTPS.');
  }
  return JSON.stringify({
    protocol: PAIRING_PROTOCOL, claim_url: url.toString(),
    code: normalizePairingCode(code), account: accountLabel,
  });
}

/** Analyse un QR scanné par l'app ; rejette tout format étranger. */
export function parsePairingQr(text) {
  let data;
  try { data = JSON.parse(String(text)); } catch {
    throw new ValidationError('QR illisible : ce n’est pas un QR d’appairage Quantum Search.');
  }
  if (!data || data.protocol !== PAIRING_PROTOCOL || !data.claim_url || !data.code) {
    throw new ValidationError('QR refusé : protocole d’appairage inconnu.');
  }
  // Re-valide l'URL (https) via le même garde-fou que l'émission.
  pairingQrPayload({ claimUrl: data.claim_url, code: data.code });
  return { claimUrl: data.claim_url, code: normalizePairingCode(data.code), accountLabel: data.account ?? null };
}

/**
 * Registre d'appairages en mémoire (le serveur MCP branche le même contrat
 * sur son store persistant). Un enregistrement ne contient jamais de secret
 * en clair : codeHash / tokenHash seulement.
 */
export class PairingRegistry {
  #pending = new Map(); // codeHash -> {subject, expiresAt, attempts}
  #devices = new Map(); // deviceId -> {subject, tokenHash, name, appVersion, capabilities, pairedAt, lastSeenAt, revoked}
  #now;
  constructor({ now = () => Date.now() } = {}) { this.#now = now; }

  /** Émet un code pour un compte. Retourne le code en clair UNE fois (affichage/QR). */
  start(subject, { ttlMs = DEFAULT_PAIRING_TTL_MS, claimUrl = null, accountLabel = null } = {}) {
    if (!subject || typeof subject !== 'string') throw new ValidationError('Appairage : compte (subject) requis.');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 30 * 60_000) {
      throw new ValidationError('Appairage : ttlMs doit être entre 1 ms et 30 min.');
    }
    const code = generatePairingCode();
    const expiresAt = this.#now() + ttlMs;
    this.#pending.set(hashSecret(normalizePairingCode(code)), { subject, expiresAt, attempts: 0 });
    return {
      code, expiresAt: new Date(expiresAt).toISOString(),
      qr: claimUrl ? pairingQrPayload({ claimUrl, code, accountLabel }) : null,
      instructions: 'Ouvre Quantum Search > Réglages > IA / MCP > Lier cet appareil, scanne le QR ou tape le code. Le code expire vite et ne sert qu’une fois.',
    };
  }

  /** L'app réclame le code : usage unique, retourne le jeton d'appareil (une fois). */
  claim(code, { deviceName = 'Quantum Search', appVersion = null, capabilities = [] } = {}) {
    const key = hashSecret(normalizePairingCode(code));
    const pending = this.#pending.get(key);
    if (!pending) throw new PolicyBlockedError('pairing-unknown-code', 'Code d’appairage inconnu ou déjà utilisé.');
    if (pending.expiresAt <= this.#now()) {
      this.#pending.delete(key);
      throw new PolicyBlockedError('pairing-expired', 'Code d’appairage expiré : génère un nouveau code.');
    }
    pending.attempts += 1;
    if (pending.attempts > DEFAULT_MAX_ATTEMPTS) {
      this.#pending.delete(key);
      throw new PolicyBlockedError('pairing-too-many-attempts', 'Trop de tentatives : code annulé, génère un nouveau code.');
    }
    this.#pending.delete(key); // usage unique, même en cas d'échec ultérieur
    const deviceId = `dev_${randomBytes(9).toString('base64url')}`;
    const deviceToken = randomBytes(32).toString('base64url');
    const device = {
      deviceId, subject: pending.subject, tokenHash: hashSecret(deviceToken),
      name: String(deviceName).slice(0, 80), appVersion: appVersion ? String(appVersion).slice(0, 40) : null,
      capabilities: Array.isArray(capabilities) ? capabilities.filter((c) => typeof c === 'string').slice(0, 64) : [],
      pairedAt: new Date(this.#now()).toISOString(), lastSeenAt: new Date(this.#now()).toISOString(),
      revoked: false,
    };
    this.#devices.set(deviceId, device);
    return { deviceId, deviceToken, subject: device.subject, pairedAt: device.pairedAt };
  }

  /** Authentifie un appareil par son jeton (comparaison à temps constant). */
  authenticate(deviceId, deviceToken) {
    const device = this.#devices.get(deviceId);
    if (!device || device.revoked || !deviceToken) return null;
    if (!safeEqualHex(device.tokenHash, hashSecret(deviceToken))) return null;
    device.lastSeenAt = new Date(this.#now()).toISOString();
    return this.#public(device);
  }

  heartbeat(deviceId, { capabilities, appVersion } = {}) {
    const device = this.#devices.get(deviceId);
    if (!device || device.revoked) return null;
    device.lastSeenAt = new Date(this.#now()).toISOString();
    if (Array.isArray(capabilities)) device.capabilities = capabilities.filter((c) => typeof c === 'string').slice(0, 64);
    if (appVersion) device.appVersion = String(appVersion).slice(0, 40);
    return this.#public(device);
  }

  list(subject) {
    return [...this.#devices.values()].filter((d) => d.subject === subject).map((d) => this.#public(d));
  }

  revoke(subject, deviceId) {
    const device = this.#devices.get(deviceId);
    if (!device || device.subject !== subject) return false;
    device.revoked = true;
    return true;
  }

  #public(d) {
    const { tokenHash, ...rest } = d;
    return { ...rest, online: this.#now() - Date.parse(d.lastSeenAt) < 90_000 };
  }
}
