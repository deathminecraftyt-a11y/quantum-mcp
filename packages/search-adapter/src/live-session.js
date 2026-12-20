/**
 * Session de navigation en direct (« vue live » façon navigateur cloud).
 *
 * L'utilisateur voit tout ce que l'IA fait dans Quantum Search : page
 * réelle (côté app), curseur IA, narration, journal d'événements, et les
 * boutons Pause / Reprendre / Arrêter. Cette classe est la machine à états
 * partagée adapter <-> app <-> MCP :
 *   idle -> running <-> paused ; running|paused -> stopped (terminal)
 * En pause ou arrêtée, aucune action IA ne passe (gate() lève un refus
 * typé). Le journal est borné, horodaté, séquencé, et ne contient jamais
 * de texte tapé ni de secret (expurgation à l'émission).
 */
import { PolicyBlockedError, ValidationError } from './errors.js';
import { redactUrl, scrubText } from './policy.js';

export const LIVE_STATES = Object.freeze(['idle', 'running', 'paused', 'stopped']);
export const LIVE_EVENT_TYPES = Object.freeze([
  'session', 'narration', 'cursor', 'action', 'approval-request',
  'approval-decision', 'blocked', 'page', 'error',
]);

export class LiveSession {
  #state = 'idle';
  #journal = [];
  #seq = 0;
  #listeners = new Set();
  #now;
  #maxEvents;
  constructor({ now = () => Date.now(), maxEvents = 500 } = {}) {
    this.#now = now;
    this.#maxEvents = Number.isInteger(maxEvents) && maxEvents > 0 ? maxEvents : 500;
  }

  get state() { return this.#state; }

  start(narration = 'Navigation IA démarrée') {
    if (this.#state === 'stopped') {
      throw new PolicyBlockedError('session-stopped', 'Session arrêtée par l’utilisateur : impossible de la relancer, démarre une nouvelle session.');
    }
    this.#state = 'running';
    return this.#emit('session', { state: this.#state, narration });
  }

  pause(narration = 'Mis en pause par l’utilisateur') {
    if (this.#state !== 'running') return this.snapshot();
    this.#state = 'paused';
    this.#emit('session', { state: this.#state, narration });
    return this.snapshot();
  }

  resume(narration = 'Repris par l’utilisateur') {
    if (this.#state === 'stopped') {
      throw new PolicyBlockedError('session-stopped', 'Session arrêtée : reprise impossible.');
    }
    if (this.#state !== 'paused') return this.snapshot();
    this.#state = 'running';
    this.#emit('session', { state: this.#state, narration });
    return this.snapshot();
  }

  /** Arrêt définitif : coupe toute action, y compris en attente d'approbation côté appelant. */
  stop(narration = 'Arrêté par l’utilisateur') {
    this.#state = 'stopped';
    this.#emit('session', { state: this.#state, narration });
    return this.snapshot();
  }

  /** À appeler avant CHAQUE action IA. Lève un refus typé si pause/arrêt. */
  gate(action = 'action') {
    if (this.#state === 'paused') {
      throw new PolicyBlockedError('session-paused', `Action « ${action} » bloquée : navigation IA en pause (l’utilisateur peut reprendre).`, { action });
    }
    if (this.#state === 'stopped') {
      throw new PolicyBlockedError('session-stopped', `Action « ${action} » bloquée : navigation IA arrêtée par l’utilisateur.`, { action });
    }
    if (this.#state === 'idle') this.start();
  }

  narrate(text) { return this.#emit('narration', { narration: String(text).slice(0, 500) }); }

  /** Position du curseur IA affichée sur la page réelle (coordonnées normalisées 0..1). */
  cursor(x, y, label = null) {
    const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
    return this.#emit('cursor', { cursor: { x: clamp(x), y: clamp(y) }, label: label ? String(label).slice(0, 120) : null });
  }

  action(action, detail = {}) {
    return this.#emit('action', { action, ...safeDetail(detail) });
  }

  blocked(action, reason) {
    return this.#emit('blocked', { action, reason: String(reason).slice(0, 200) });
  }

  approval(action, phase, detail = {}) {
    const type = phase === 'request' ? 'approval-request' : 'approval-decision';
    return this.#emit(type, { action, ...safeDetail(detail) });
  }

  page(tab) {
    return this.#emit('page', {
      tabId: tab?.id ?? null, url: tab?.url ? redactUrl(tab.url) : null,
      title: tab?.title ? scrubText(String(tab.title)).slice(0, 200) : null,
    });
  }

  onEvent(listener) {
    if (typeof listener !== 'function') throw new ValidationError('LiveSession.onEvent : fonction requise.');
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Journal depuis un numéro de séquence (polling vue live / MCP). */
  eventsSince(sinceSeq = 0, limit = 200) {
    const since = Number(sinceSeq) || 0;
    return this.#journal.filter((e) => e.seq > since).slice(0, Math.min(500, Math.max(1, limit)));
  }

  snapshot() {
    return { state: this.#state, lastSeq: this.#seq, events: this.#journal.length };
  }

  #emit(type, fields) {
    if (!LIVE_EVENT_TYPES.includes(type)) throw new ValidationError(`Événement live inconnu : ${type}`);
    const event = { seq: ++this.#seq, at: new Date(this.#now()).toISOString(), type, ...fields };
    this.#journal.push(event);
    if (this.#journal.length > this.#maxEvents) this.#journal.splice(0, this.#journal.length - this.#maxEvents);
    for (const listener of this.#listeners) {
      try { listener(event); } catch { /* un écouteur cassé ne casse pas la session */ }
    }
    return event;
  }
}

/** Ne laisse passer que des champs sûrs : jamais de texte tapé, jamais d'URL brute. */
function safeDetail(detail) {
  const out = {};
  for (const key of ['tabId', 'selector', 'label', 'origin', 'textLength', 'approved', 'scope', 'reason', 'queryLength']) {
    if (detail?.[key] !== undefined) {
      out[key] = typeof detail[key] === 'string' ? scrubText(detail[key]).slice(0, 300) : detail[key];
    }
  }
  if (detail?.url) out.url = redactUrl(detail.url);
  return out;
}
