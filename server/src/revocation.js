// Registre de révocation durable (tombstones) — consulté à CHAQUE requête
// MCP, à chaque échange/refresh de jeton et avant émission d'un code.
//
// Modèle : Quantum Chat (racine d'identité) émet un événement signé avec le
// secret de pont existant (POST /bridge/revocation, typ=quantum_revocation_event).
// Le MCP pose un tombstone monotone dans le store durable (Upstash en prod) :
//   - subject        : tous les jetons du compte authentifiés avant l'événement
//   - subject_client : les jetons d'un client IA du compte (avant l'événement)
//   - family         : une famille refresh précise (avant l'événement)
//   - device         : tombstone appareil Search existant (search-revoked:<id>)
// Sémantique revokedBefore : un jeton dont auth_time (sinon iat) est
// <= revokedBefore est mort. Une NOUVELLE authentification postérieure
// (ex. après changement de mot de passe) n'est pas ressuscitée par erreur :
// elle porte un auth_time > revokedBefore et Chat reste maître de l'émettre
// (compte supprimé/désactivé = Chat n'émet plus d'assertion allow).
// Monotone : revokedBefore et epoch ne reculent jamais (CAS atomique),
// rejeu du même event_id = idempotent. Enregistrement illisible/malformé
// = bloqué (fail-closed). Clés = HMAC des identifiants, jamais en clair.
import { hashId } from "./tokens.js";
import { updateStoreValue } from "./store.js";

export const REVOCATION_KINDS = ["subject", "subject_client", "family", "device"];
// > durée absolue de session (90 j) + marge large : un tombstone ne doit
// jamais expirer avant les jetons qu'il tue.
export const REVOCATION_TTL_SEC = 400 * 24 * 3600;
const DEVICE_TOMBSTONE_TTL_SEC = 90 * 24 * 3600; // aligné search-device

export const revocationSubjectKey = (secret, sub) =>
  `revoked-subject:${hashId(secret, `subject:${sub}`)}`;
export const revocationClientKey = (secret, sub, clientId) =>
  `revoked-client:${hashId(secret, `subject-client:${sub}\n${clientId}`)}`;
export const revocationFamilyKey = (secret, fid) =>
  `revoked-family:${hashId(secret, `family:${fid}`)}`;
export const revocationEventKey = (secret, eventId) =>
  `revocation-event:${hashId(secret, `event:${eventId}`)}`;

/** Clés à lire (une seule phase getMany) pour un jeton sub/client/fid. */
export function revocationKeysFor(secret, { sub, clientId, fid }) {
  const keys = [revocationSubjectKey(secret, sub)];
  if (clientId) keys.push(revocationClientKey(secret, sub, clientId));
  if (fid) keys.push(revocationFamilyKey(secret, fid));
  return keys;
}

/**
 * Verdict pur sur les tombstones lus. authTimeSec = auth_time du jeton
 * (sinon iat). Tout enregistrement présent mais malformé bloque.
 */
export function revocationBlocks(records, authTimeSec) {
  for (const record of records ?? []) {
    if (record === null || record === undefined) continue;
    if (typeof record !== "object" || Array.isArray(record) ||
        record.v !== 1 || !REVOCATION_KINDS.includes(record.kind) ||
        typeof record.revokedBefore !== "number" ||
        !Number.isFinite(record.revokedBefore) || record.revokedBefore < 0) {
      return true; // fail-closed
    }
    if (typeof authTimeSec !== "number" || !Number.isFinite(authTimeSec)) return true;
    if (authTimeSec <= record.revokedBefore) return true;
  }
  return false;
}

/** Lecture + verdict (lève si le store tombe : l'appelant répond 503). */
export async function isRevoked(store, secret, { sub, clientId, fid, authTimeSec }) {
  const records = await store.getMany(revocationKeysFor(secret, { sub, clientId, fid }));
  return revocationBlocks(records, authTimeSec);
}

function tombstoneKey(secret, event) {
  switch (event.kind) {
    case "subject": return revocationSubjectKey(secret, event.sub);
    case "subject_client": return revocationClientKey(secret, event.sub, event.client_id);
    case "family": return revocationFamilyKey(secret, event.fid);
    default: return null;
  }
}

/**
 * Applique un événement validé (signature vérifiée par l'appelant).
 * Idempotent et monotone. Retourne { applied, duplicate, revokedBefore, epoch }.
 */
export async function applyRevocationEvent(store, secret, event, nowSec) {
  const eventKey = revocationEventKey(secret, event.event_id);
  const prior = await store.get(eventKey);
  const revokedBefore = Math.min(event.revoked_before ?? nowSec, nowSec);
  const epoch = Number.isInteger(event.epoch) && event.epoch >= 0 ? event.epoch : 0;

  if (event.kind === "device") {
    // Même tombstone que search.device_revoke : posé avant toute mutation,
    // l'auth appareil le consulte à chaque requête device.
    await store.set(`search-revoked:${event.device_id}`,
      { revokedAt: new Date(nowSec * 1000).toISOString() }, DEVICE_TOMBSTONE_TTL_SEC);
  } else {
    const key = tombstoneKey(secret, event);
    await updateStoreValue(store, key, (current) => {
      const prevBefore = typeof current?.revokedBefore === "number" ? current.revokedBefore : 0;
      const prevEpoch = Number.isInteger(current?.epoch) ? current.epoch : 0;
      return {
        value: {
          v: 1, kind: event.kind,
          revokedBefore: Math.max(prevBefore, revokedBefore),
          epoch: Math.max(prevEpoch, epoch),
          updatedAt: nowSec,
        },
        ttlSec: REVOCATION_TTL_SEC,
      };
    }, { ttlSec: REVOCATION_TTL_SEC });
  }
  if (!prior) {
    await store.setIfAbsent(eventKey,
      { kind: event.kind, appliedAt: nowSec }, REVOCATION_TTL_SEC);
  }
  return { applied: true, duplicate: Boolean(prior), revokedBefore, epoch };
}
