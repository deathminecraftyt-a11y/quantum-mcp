/**
 * Adaptateur Quantum-Search découplé et versionné.
 *
 * Interface host minimale attendue (voir detect.js pour les formes v1/v2) :
 *   tabs / read / screenshot / navigate / click / type
 * Le host est injecté : l'adaptateur ne connaît ni Android, ni le transport
 * (relais, WebSocket, bridge natif…), ni le serveur MCP. Il ajoute par-dessus :
 *   - feature detection à chaque appel + dégradation gracieuse ;
 *   - blocages durs privé / mot de passe / paiement (policy.js) ;
 *   - approbation utilisateur pour les actions mutantes (navigate/click/type).
 *
 * @typedef {Object} SearchHost
 * @property {(string|number)} [version]        Version de l'interface host.
 * @property {Function} [describe]              Manifeste {version, capabilities}.
 * @property {Function} [listTabs]              v1 : () => Promise<Tab[]>
 * @property {Function} [readPage]              v1 : (tabId) => Promise<any>
 * @property {Function} [screenshot]            v1 : (tabId) => Promise<any>
 * @property {Function} [navigate]              v1 : (tabId, url) => Promise<any>
 * @property {Function} [click]                 v1 : (tabId, target) => Promise<any>
 * @property {Function} [typeText]              v1 : (tabId, target, text) => Promise<any>
 * @property {{list:Function}} [tabs]           v2
 * @property {{read:Function, screenshot:Function, navigate:Function,
 *             click:Function, type:Function}} [page]  v2
 *
 * @typedef {Object} AdapterOptions
 * @property {Function|{request:Function}} [approval]
 *   Demande d'approbation : (demande) => boolean | {approved, scope?, reason?}
 *   `scope: 'session'` mémorise l'accord pour (action + origine) le temps de la session.
 *   Absent = actions mutantes refusées (défaut sûr), sauf approvalMode 'never'.
 * @property {'required'|'never'} [approvalMode='required']
 * @property {string[]} [requireApprovalFor]    Actions soumises à approbation
 *   (défaut : navigate, click, type ; peut inclure read/screenshot/tabs).
 * @property {number} [approvalTimeoutMs=30000]
 * @property {boolean} [strictPrivacy=true]
 *   true : si les onglets ne sont pas listables, impossible de vérifier qu'un
 *   onglet n'est pas privé => lecture/pilotage refusés.
 * @property {number} [maxTypeLength=10000]
 */
import { ADAPTER_VERSION, detectCapabilities, isCapabilityGoneError, resolveCapability } from './detect.js';
import {
  assertClickTargetAllowed, assertNavigableUrl, assertNotCookieCaptcha,
  assertNotSensitiveUrl, assertTypeTargetAllowed,
  assertTypedTextAllowed, isPaymentUrl, isPrivateTab, publicTab, redactUrl,
  scrubText, scrubValue, sensitiveCategory,
} from './policy.js';
import { LiveSession } from './live-session.js';
import {
  ApprovalError, CapabilityUnavailableError, PolicyBlockedError, ValidationError,
} from './errors.js';

const MUTATING = ['navigate', 'click', 'type', 'openTab', 'closeTab', 'scroll', 'webSearch', 'bookmarkAdd', 'bookmarkRemove'];
const ACTION_CAPABILITY = {
  tabs: 'tabs.list',
  read: 'page.read',
  screenshot: 'page.screenshot',
  navigate: 'page.navigate',
  click: 'page.click',
  type: 'page.type',
  openTab: 'tabs.open',
  closeTab: 'tabs.close',
  scroll: 'page.scroll',
  pageSearch: 'page.search',
  webSearch: 'search.web',
  bookmarks: 'bookmarks.list',
  bookmarkAdd: 'bookmarks.add',
  bookmarkRemove: 'bookmarks.remove',
  history: 'history.list',
};

function assertTabId(tabId) {
  if ((typeof tabId !== 'string' || tabId.trim() === '') && typeof tabId !== 'number') {
    throw new ValidationError('tabId manquant ou invalide.');
  }
  return tabId;
}

function normalizeTarget(target) {
  if (typeof target === 'string' && target.trim() !== '') return { selector: target };
  if (target && typeof target === 'object' && typeof target.selector === 'string' && target.selector.trim() !== '') {
    return target;
  }
  throw new ValidationError('Cible invalide : sélecteur (chaîne) ou { selector, … } attendu.');
}

export class QuantumSearchAdapter {
  #host;
  #approval;
  #approvalMode;
  #requireApprovalFor;
  #approvalTimeoutMs;
  #strictPrivacy;
  #maxTypeLength;
  /** Capacités perdues en cours de session (refusées par le host après mise à jour). */
  #lost = new Set();
  /** Accords de session : clé `${action}@${origine}`. */
  #sessionApprovals = new Set();
  /** Session live (vue directe) : gate pause/arrêt + journal/narration. */
  #live;

  constructor(host, options = {}) {
    if (!host || (typeof host !== 'object' && typeof host !== 'function')) {
      throw new ValidationError('Host Quantum-Search manquant : un objet host est requis.');
    }
    this.#host = host;
    this.#approval = options.approval ?? null;
    this.#approvalMode = options.approvalMode ?? 'required';
    if (!['required', 'never'].includes(this.#approvalMode)) {
      throw new ValidationError(`approvalMode inconnu : ${this.#approvalMode}`);
    }
    // Validation stricte des options : une faute de frappe dans
    // requireApprovalFor ne doit jamais désactiver silencieusement
    // l'approbation d'une action mutante.
    const requireApprovalFor = options.requireApprovalFor ?? MUTATING;
    if (!Array.isArray(requireApprovalFor)
        || requireApprovalFor.some((a) => !(a in ACTION_CAPABILITY))) {
      throw new ValidationError(
        `requireApprovalFor invalide : actions connues = ${Object.keys(ACTION_CAPABILITY).join(', ')}.`,
      );
    }
    this.#requireApprovalFor = new Set(requireApprovalFor);
    this.#approvalTimeoutMs = options.approvalTimeoutMs ?? 30_000;
    if (!Number.isFinite(this.#approvalTimeoutMs) || this.#approvalTimeoutMs <= 0) {
      throw new ValidationError('approvalTimeoutMs doit être un nombre positif.');
    }
    this.#strictPrivacy = options.strictPrivacy !== false; // strict par défaut: onglet privé non vérifiable = refus
    this.#maxTypeLength = options.maxTypeLength ?? 10_000;
    if (!Number.isInteger(this.#maxTypeLength) || this.#maxTypeLength < 0) {
      throw new ValidationError('maxTypeLength doit être un entier positif ou nul.');
    }
    // Session live injectable (partagée avec l'UI app / le MCP) ; sinon
    // l'adaptateur en crée une, consultable via adapter.live.
    this.#live = options.live ?? new LiveSession();
    // Aucune capacité exigée à la construction : un host partiel dégrade, ne casse pas.
  }

  /** Session de navigation en direct (état, journal, pause/reprendre/arrêter). */
  get live() { return this.#live; }
  pause() { return this.#live.pause(); }
  resume() { return this.#live.resume(); }
  stop() { this.#live.stop(); this.#sessionApprovals.clear(); return this.#live.snapshot(); }

  get adapterVersion() {
    return ADAPTER_VERSION;
  }

  /** Sonde fraîche du host (jamais de cache de fonctions : une MAJ peut tout changer). */
  capabilities() {
    return detectCapabilities(this.#host, { lost: this.#lost });
  }

  /** État de santé synthétique pour le serveur MCP / l'UI. */
  health() {
    const probe = this.capabilities();
    const available = Object.entries(probe.capabilities)
      .filter(([, c]) => c.available)
      .map(([name]) => name);
    return {
      ok: available.length > 0,
      degraded: probe.degraded,
      adapterVersion: probe.adapterVersion,
      hostVersion: probe.hostVersion,
      hostSupported: probe.supported,
      available,
      missing: probe.missing,
      missingExtended: probe.missingExtended,
      live: this.#live.snapshot(),
      warnings: probe.warnings,
    };
  }

  /** Oublie les capacités marquées perdues et les accords de session (ex. après MAJ du host). */
  reset() {
    this.#lost.clear();
    this.#sessionApprovals.clear();
  }

  // ---------------------------------------------------------------- interne

  #envelope(action, data, extraMeta = {}) {
    const probe = this.capabilities();
    return {
      ok: true,
      action,
      capability: ACTION_CAPABILITY[action],
      data,
      meta: {
        adapterVersion: ADAPTER_VERSION,
        hostVersion: probe.hostVersion,
        degraded: probe.degraded,
        ...extraMeta,
      },
    };
  }

  async #call(capability, args) {
    const hit = this.#lost.has(capability) ? null : resolveCapability(this.#host, capability);
    if (!hit) {
      throw new CapabilityUnavailableError(capability, {
        hostVersion: this.capabilities().hostVersion,
        reason: this.#lost.has(capability) ? 'lost-at-runtime' : 'missing',
      });
    }
    try {
      return await hit.fn.apply(hit.thisArg, args);
    } catch (err) {
      if (isCapabilityGoneError(err)) {
        // Mise à jour du navigateur : la capacité a disparu sous nos pieds.
        this.#lost.add(capability);
        throw new CapabilityUnavailableError(capability, {
          hostVersion: this.capabilities().hostVersion,
          reason: 'removed-by-host',
        });
      }
      throw err;
    }
  }

  /**
   * Vérifie qu'un onglet existe et n'est pas privé, quand le host sait lister.
   * Retourne { privacyVerified, tab } ; lève PolicyBlockedError si privé/introuvable.
   */
  async #guardTab(tabId, { blockPaymentPage = false, blockSensitive = false } = {}) {
    const canList = !this.#lost.has('tabs.list') && resolveCapability(this.#host, 'tabs.list');
    if (!canList) {
      if (this.#strictPrivacy) {
        throw new PolicyBlockedError(
          'privacy-unverifiable',
          'Impossible de vérifier que l’onglet n’est pas privé (tabs.list indisponible) : action refusée en mode strict.',
          { tabId },
        );
      }
      return { privacyVerified: false, tab: null };
    }
    let tabs;
    try {
      tabs = await this.#rawTabs();
    } catch (err) {
      if (!(err instanceof CapabilityUnavailableError)) throw err;
      // tabs.list vient d'être retirée par une MAJ : on dégrade comme si
      // elle n'avait jamais existé (refus seulement en mode strict).
      if (this.#strictPrivacy) {
        throw new PolicyBlockedError(
          'privacy-unverifiable',
          'Impossible de vérifier que l’onglet n’est pas privé (tabs.list perdue) : action refusée en mode strict.',
          { tabId },
        );
      }
      return { privacyVerified: false, tab: null };
    }
    const tab = tabs.find((t) => t && typeof t === 'object' && String(t.id ?? t.tabId) === String(tabId));
    if (!tab) {
      throw new PolicyBlockedError('tab-not-found', `Onglet introuvable : ${tabId}.`, { tabId });
    }
    if (isPrivateTab(tab)) {
      throw new PolicyBlockedError(
        'private-tab',
        'Onglet privé/incognito : lecture et pilotage interdits.',
        { tabId },
      );
    }
    if (blockSensitive && sensitiveCategory(tab.url)) {
      throw new PolicyBlockedError(
        'sensitive-domain',
        `Domaine sensible (${sensitiveCategory(tab.url)}) : l’IA ne lit ni ne pilote cette page, l’utilisateur prend la main.`,
        { tabId, category: sensitiveCategory(tab.url) },
      );
    }
    if (blockPaymentPage && isPaymentUrl(tab.url)) {
      throw new PolicyBlockedError(
        'payment-page',
        'Page de paiement : clic, saisie et capture interdits (seule la lecture expurgée et la navigation sortante sont permises).',
        { tabId },
      );
    }
    return { privacyVerified: true, tab };
  }

  async #rawTabs() {
    const raw = await this.#call('tabs.list', []);
    // Formes tolérées (host futur) : tableau, {tabs|items|results}, itérable.
    let list = Array.isArray(raw) ? raw : raw?.tabs ?? raw?.items ?? raw?.results;
    if (!Array.isArray(list) && raw && typeof raw[Symbol.iterator] === 'function'
        && typeof raw !== 'string') {
      list = [...raw];
    }
    if (!Array.isArray(list)) {
      throw new ValidationError('Réponse host invalide pour tabs.list : tableau d’onglets attendu.');
    }
    // Entrées malformées (null, chaînes…) ignorées, jamais de crash.
    return list.filter((t) => t && typeof t === 'object');
  }

  async #requestApproval(action, detail) {
    if (this.#approvalMode === 'never' || !this.#requireApprovalFor.has(action)) return;
    const sessionKey = detail.origin ? `${action}@${detail.origin}` : null;
    if (sessionKey && this.#sessionApprovals.has(sessionKey)) return;

    const requestFn = typeof this.#approval === 'function'
      ? this.#approval
      : this.#approval?.request?.bind(this.#approval);
    if (!requestFn) {
      throw new ApprovalError(
        'no-approver',
        `Action « ${action} » refusée : aucun mécanisme d’approbation configuré (défaut sûr).`,
        { action },
      );
    }

    this.#live.approval(action, 'request', detail);
    const request = {
      action,
      capability: ACTION_CAPABILITY[action],
      adapterVersion: ADAPTER_VERSION,
      hostVersion: this.capabilities().hostVersion,
      requestedAt: new Date().toISOString(),
      ...detail, // ne contient jamais le texte tapé, seulement sa longueur
    };

    let timer;
    let result;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => requestFn(request)),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new ApprovalError('timeout', `Approbation « ${action} » expirée.`, { action })),
            this.#approvalTimeoutMs,
          );
          // Pas d'unref : le timeout doit pouvoir se déclencher même si
          // l'approbateur ne répond jamais et qu'aucun autre handle ne
          // maintient l'event loop (sinon tests CI annulés, run failed).
          // Le timer est effacé dans le finally dès que la course se règle.
        }),
      ]);
    } catch (err) {
      if (err instanceof ApprovalError) throw err;
      throw new ApprovalError(
        'approver-error',
        `Approbation « ${action} » impossible (mécanisme d’approbation en erreur) : action refusée par prudence.`,
        { action },
      );
    } finally {
      clearTimeout(timer);
    }

    const approved = result === true || result?.approved === true;
    this.#live.approval(action, 'decision', { approved, scope: result?.scope ?? 'once' });
    // L'utilisateur a pu mettre en pause / arrêter pendant l'attente.
    this.#live.gate(action);
    if (!approved) {
      throw new ApprovalError(
        'denied',
        `Action « ${action} » refusée par l’utilisateur.`,
        { action, reason: typeof result?.reason === 'string' ? result.reason : undefined },
      );
    }
    if (result?.scope === 'session' && sessionKey) this.#sessionApprovals.add(sessionKey);
  }

  /** Gate live + journal : toute action IA passe ici (pause/arrêt = refus typé). */
  async #runLive(action, detail, narration, fn) {
    try {
      this.#live.gate(action);
    } catch (err) {
      this.#live.blocked(action, err.code ?? 'blocked');
      throw err;
    }
    if (narration) this.#live.narrate(narration);
    try {
      const out = await fn();
      this.#live.action(action, detail);
      return out;
    } catch (err) {
      this.#live.blocked(action, err?.details?.reason ?? err?.code ?? 'error');
      throw err;
    }
  }

  // ------------------------------------------------------------------- API

  /** Liste les onglets publics (les privés sont filtrés, URL nettoyées). */
  async listTabs() {
    return this.#runLive('tabs', {}, 'Je regarde les onglets ouverts', async () => {
    await this.#requestApproval('tabs', {});
    const tabs = await this.#rawTabs();
    const visible = tabs.filter((t) => !isPrivateTab(t)).map(publicTab).filter(Boolean);
    return this.#envelope('tabs', visible, {
      privateTabsHidden: tabs.length - visible.length,
    });
    });
  }

  /** Lit le contenu d'un onglet public. Les numéros de carte sont masqués. */
  async read(tabId) {
    assertTabId(tabId);
    this.#live.gate('read');
    this.#live.narrate('Je lis la page');
    await this.#guardTab(tabId, { blockSensitive: true });
    await this.#requestApproval('read', { tabId });
    // Re-vérification après approbation : l'onglet a pu devenir privé
    // pendant l'attente de l'utilisateur (TOCTOU).
    const { privacyVerified, tab } = await this.#guardTab(tabId, { blockSensitive: true });
    this.#live.page(tab);
    const data = await this.#call('page.read', [tabId]);
    return this.#envelope('read', scrubValue(data), { privacyVerified });
  }

  /** Capture d'écran d'un onglet public (données host transmises telles quelles). */
  async screenshot(tabId) {
    assertTabId(tabId);
    this.#live.gate('screenshot');
    await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    await this.#requestApproval('screenshot', { tabId });
    const { privacyVerified } = await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    const data = await this.#call('page.screenshot', [tabId]);
    return this.#envelope('screenshot', data, { privacyVerified });
  }

  /** Navigue un onglet public vers une URL http(s) hors paiement. Approbation requise. */
  async navigate(tabId, url) {
    assertTabId(tabId);
    this.#live.gate('navigate');
    const parsed = assertNavigableUrl(url);
    assertNotSensitiveUrl(parsed.toString());
    this.#live.narrate(`Je navigue vers ${parsed.hostname}`);
    await this.#guardTab(tabId);
    await this.#requestApproval('navigate', {
      tabId, url: redactUrl(parsed.toString()), origin: parsed.origin,
    });
    const { privacyVerified } = await this.#guardTab(tabId);
    const data = await this.#call('page.navigate', [tabId, parsed.toString()]);
    return this.#envelope(
      'navigate',
      scrubValue(data ?? { tabId, url: parsed.toString() }),
      { privacyVerified },
    );
  }

  /** Clique une cible non-paiement d'un onglet public. Approbation requise. */
  async click(tabId, target) {
    assertTabId(tabId);
    this.#live.gate('click');
    const normalized = normalizeTarget(target);
    assertClickTargetAllowed(normalized);
    assertNotCookieCaptcha(normalized);
    const { tab } = await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    await this.#requestApproval('click', {
      tabId,
      selector: normalized.selector,
      label: normalized.label ?? normalized.text ?? null,
      origin: tab?.url ? safeOrigin(tab.url) : null,
    });
    const { privacyVerified } = await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    this.#live.narrate(`Je clique ${normalized.label ?? normalized.text ?? normalized.selector}`);
    const data = await this.#call('page.click', [tabId, normalized]);
    return this.#envelope(
      'click',
      scrubValue(data ?? { tabId, selector: normalized.selector }),
      { privacyVerified },
    );
  }

  /**
   * Tape du texte dans un champ ordinaire d'un onglet public.
   * Bloqué : champ mot de passe/OTP, champ paiement, texte carte/IBAN.
   * Approbation requise ; le texte n'est jamais inclus dans la demande.
   */
  async type(tabId, target, text) {
    assertTabId(tabId);
    this.#live.gate('type');
    const normalized = normalizeTarget(target);
    if (typeof text !== 'string') throw new ValidationError('Texte à taper non textuel.');
    if (text.length > this.#maxTypeLength) {
      throw new ValidationError(`Texte trop long (${text.length} > ${this.#maxTypeLength}).`);
    }
    assertNotCookieCaptcha(normalized);
    assertTypedTextAllowed(text);
    assertTypeTargetAllowed(normalized);
    const { tab } = await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    await this.#requestApproval('type', {
      tabId,
      selector: normalized.selector,
      label: normalized.label ?? normalized.text ?? null,
      textLength: text.length,
      origin: tab?.url ? safeOrigin(tab.url) : null,
    });
    const { privacyVerified } = await this.#guardTab(tabId, { blockPaymentPage: true, blockSensitive: true });
    this.#live.narrate('Je tape du texte (jamais journalisé)');
    const data = await this.#call('page.type', [tabId, normalized, text]);
    return this.#envelope(
      'type',
      scrubValue(data ?? { tabId, selector: normalized.selector, typed: text.length }),
      { privacyVerified },
    );
  }
  // ------------------------------------------- navigation directe (1.2.0)

  /** Ouvre un nouvel onglet public (jamais privé, jamais domaine sensible/paiement). */
  async openTab(url) {
    this.#live.gate('openTab');
    const parsed = url ? assertNavigableUrl(url) : null;
    if (parsed) assertNotSensitiveUrl(parsed.toString());
    await this.#requestApproval('openTab', { url: parsed ? redactUrl(parsed.toString()) : null, origin: parsed?.origin ?? null });
    this.#live.gate('openTab');
    this.#live.narrate(parsed ? `J’ouvre un onglet sur ${parsed.hostname}` : 'J’ouvre un nouvel onglet');
    const data = await this.#call('tabs.open', [parsed ? { url: parsed.toString(), private: false } : { private: false }]);
    const out = scrubValue(data ?? { url: parsed?.toString() ?? null });
    this.#live.action('openTab', { url: parsed?.toString() });
    return this.#envelope('openTab', out, {});
  }

  /** Ferme un onglet public (un onglet privé n'est jamais touché). */
  async closeTab(tabId) {
    assertTabId(tabId);
    this.#live.gate('closeTab');
    const { tab } = await this.#guardTab(tabId);
    await this.#requestApproval('closeTab', { tabId, origin: tab?.url ? safeOrigin(tab.url) : null });
    await this.#guardTab(tabId);
    this.#live.narrate('Je ferme l’onglet');
    const data = await this.#call('tabs.close', [tabId]);
    this.#live.action('closeTab', { tabId });
    return this.#envelope('closeTab', scrubValue(data ?? { tabId, closed: true }), {});
  }

  /** Défile dans la page (direction + quantité bornée). */
  async scroll(tabId, { direction = 'down', amount = 600 } = {}) {
    assertTabId(tabId);
    this.#live.gate('scroll');
    if (!['down', 'up', 'top', 'bottom'].includes(direction)) {
      throw new ValidationError(`Direction de défilement inconnue : ${direction}`);
    }
    const bounded = Math.min(10000, Math.max(0, Number(amount) || 0));
    const { tab } = await this.#guardTab(tabId, { blockSensitive: true });
    await this.#requestApproval('scroll', { tabId, origin: tab?.url ? safeOrigin(tab.url) : null });
    await this.#guardTab(tabId, { blockSensitive: true });
    this.#live.narrate(direction === 'up' ? 'Je remonte dans la page' : 'Je descends dans la page');
    const data = await this.#call('page.scroll', [tabId, { direction, amount: bounded }]);
    this.#live.action('scroll', { tabId });
    return this.#envelope('scroll', scrubValue(data ?? { tabId, direction, amount: bounded }), {});
  }

  /** Cherche un texte dans la page (lecture seule, contenu non fiable). */
  async pageSearch(tabId, query) {
    assertTabId(tabId);
    this.#live.gate('pageSearch');
    if (typeof query !== 'string' || query.trim() === '' || query.length > 500) {
      throw new ValidationError('Recherche dans la page : requête de 1 à 500 caractères.');
    }
    await this.#guardTab(tabId, { blockSensitive: true });
    await this.#requestApproval('pageSearch', { tabId, queryLength: query.length });
    await this.#guardTab(tabId, { blockSensitive: true });
    this.#live.narrate('Je cherche dans la page');
    const data = await this.#call('page.search', [tabId, query]);
    return this.#envelope('pageSearch', scrubValue(data), { untrustedContent: true });
  }

  /** Recherche web via le moteur choisi dans l'app (le host décide du moteur). */
  async webSearch(query, { engine = null, tabId = null } = {}) {
    this.#live.gate('webSearch');
    if (typeof query !== 'string' || query.trim() === '' || query.length > 500) {
      throw new ValidationError('Recherche web : requête de 1 à 500 caractères.');
    }
    assertTypedTextAllowed(query);
    if (tabId != null) await this.#guardTab(tabId);
    await this.#requestApproval('webSearch', { tabId, queryLength: query.length, label: engine });
    this.#live.gate('webSearch');
    this.#live.narrate('Je lance une recherche web');
    const data = await this.#call('search.web', [{ query, engine, tabId }]);
    this.#live.action('webSearch', { queryLength: query.length });
    return this.#envelope('webSearch', scrubValue(data), { untrustedContent: true });
  }

  /** Favoris (lecture) : URL expurgées, jamais de dossier privé/coffre. */
  async listBookmarks() {
    this.#live.gate('bookmarks');
    await this.#requestApproval('bookmarks', {});
    const data = await this.#call('bookmarks.list', []);
    return this.#envelope('bookmarks', scrubValue(normalizeList(data)), {});
  }

  async addBookmark(url, title = null) {
    this.#live.gate('bookmarkAdd');
    const parsed = assertNavigableUrl(url);
    await this.#requestApproval('bookmarkAdd', { url: redactUrl(parsed.toString()), origin: parsed.origin });
    this.#live.gate('bookmarkAdd');
    const data = await this.#call('bookmarks.add', [{ url: parsed.toString(), title: title ? String(title).slice(0, 200) : null }]);
    this.#live.action('bookmarkAdd', { url: parsed.toString() });
    return this.#envelope('bookmarkAdd', scrubValue(data ?? { url: parsed.toString() }), {});
  }

  async removeBookmark(id) {
    this.#live.gate('bookmarkRemove');
    if ((typeof id !== 'string' || id.trim() === '') && typeof id !== 'number') {
      throw new ValidationError('bookmarkRemove : id requis.');
    }
    await this.#requestApproval('bookmarkRemove', { label: String(id) });
    this.#live.gate('bookmarkRemove');
    const data = await this.#call('bookmarks.remove', [id]);
    this.#live.action('bookmarkRemove', { label: String(id) });
    return this.#envelope('bookmarkRemove', scrubValue(data ?? { id, removed: true }), {});
  }

  /**
   * Historique (lecture, requête optionnelle). Les entrées de domaines
   * sensibles/paiement et les URL à paramètres secrets sont filtrées ici,
   * même si le host les renvoie.
   */
  async listHistory(query = null, limit = 50) {
    this.#live.gate('history');
    const bounded = Math.min(200, Math.max(1, Number(limit) || 50));
    await this.#requestApproval('history', { queryLength: query ? String(query).length : 0 });
    const data = await this.#call('history.list', [{ query: query ? String(query).slice(0, 200) : null, limit: bounded }]);
    const entries = normalizeList(data)
      .filter((e) => e && typeof e === 'object' && !isPrivateTab(e)
        && !sensitiveCategory(e.url) && !isPaymentUrl(e.url))
      .slice(0, bounded)
      .map((e) => ({ url: redactUrl(e.url ?? null), title: e.title ? scrubText(String(e.title)).slice(0, 200) : null, visitedAt: e.visitedAt ?? e.time ?? null }));
    return this.#envelope('history', entries, {});
  }

}

function normalizeList(data) {
  const list = Array.isArray(data) ? data : data?.items ?? data?.results ?? data?.bookmarks ?? data?.history;
  return Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Fabrique de commodité. */
export function createSearchAdapter(host, options) {
  return new QuantumSearchAdapter(host, options);
}
