/**
 * Faux hosts Quantum-Search pour les tests :
 *  - v1 : interface plate historique, sans manifeste ;
 *  - v2 : namespaces tabs/page + describe() ;
 *  - futur (v99) : version inconnue, screenshot supprimé par la « mise à jour »,
 *    champs inconnus partout, une capacité déclarée mais absente.
 * Chaque host journalise ses appels dans `host.calls`.
 */

export const PUBLIC_TAB = { id: 'tab-1', url: 'https://exemple.fr/article?token=secret123&page=2', title: 'Article', active: true };
export const PRIVATE_TAB = { id: 'tab-priv', url: 'https://banque.exemple.fr/compte', title: 'Banque', private: true };

function baseTabs() {
  return [structuredClone(PUBLIC_TAB), structuredClone(PRIVATE_TAB)];
}

export function makeHostV1(overrides = {}) {
  const host = {
    version: '1.4.0',
    calls: [],
    async listTabs() {
      host.calls.push(['listTabs']);
      return baseTabs();
    },
    async readPage(tabId) {
      host.calls.push(['readPage', tabId]);
      return { tabId, text: 'Contenu public. Carte test 4242 4242 4242 4242 dans le texte.' };
    },
    async screenshot(tabId) {
      host.calls.push(['screenshot', tabId]);
      return { tabId, format: 'png', data: 'iVBORw0KGgo=' };
    },
    async navigate(tabId, url) {
      host.calls.push(['navigate', tabId, url]);
      return { tabId, url };
    },
    async click(tabId, target) {
      host.calls.push(['click', tabId, target]);
      return { tabId, clicked: target.selector };
    },
    async typeText(tabId, target, text) {
      host.calls.push(['typeText', tabId, target, text]);
      return { tabId, typed: text.length };
    },
    ...overrides,
  };
  return host;
}

export function makeHostV2(overrides = {}) {
  const host = {
    calls: [],
    describe() {
      return {
        version: '2.1.0',
        capabilities: ['tabs.list', 'page.read', 'page.screenshot', 'page.navigate', 'page.click', 'page.type'],
      };
    },
    tabs: {
      async list() {
        host.calls.push(['tabs.list']);
        return baseTabs();
      },
    },
    page: {
      async read(tabId) {
        host.calls.push(['page.read', tabId]);
        return { tabId, text: 'Contenu v2' };
      },
      async screenshot(tabId) {
        host.calls.push(['page.screenshot', tabId]);
        return { tabId, format: 'jpeg', data: '/9j/' };
      },
      async navigate(tabId, url) {
        host.calls.push(['page.navigate', tabId, url]);
        return { tabId, url };
      },
      async click(tabId, target) {
        host.calls.push(['page.click', tabId, target]);
        return { tabId, clicked: target.selector };
      },
      async type(tabId, target, text) {
        host.calls.push(['page.type', tabId, target, text]);
        return { tabId, typed: text.length };
      },
    },
    ...overrides,
  };
  return host;
}

/**
 * Host « futur » après une mise à jour qui a supprimé screenshot et click,
 * déclare à tort page.screenshot, et ajoute des champs inconnus.
 */
export function makeHostFuture(overrides = {}) {
  const host = {
    version: '99.0.0',
    calls: [],
    nouveauChampInconnu: { hologrammes: true },
    describe() {
      return {
        version: '99.0.0',
        capabilities: ['tabs.list', 'page.read', 'page.screenshot', 'page.navigate', 'page.type', 'page.teleport'],
        futur: true,
      };
    },
    tabs: {
      async list() {
        host.calls.push(['tabs.list']);
        return baseTabs();
      },
    },
    page: {
      async read(tabId) {
        host.calls.push(['page.read', tabId]);
        return { tabId, text: 'Contenu futur', hologramme: 'xyz' };
      },
      // screenshot et click : supprimés par la mise à jour.
      async navigate(tabId, url) {
        host.calls.push(['page.navigate', tabId, url]);
        return { tabId, url };
      },
      async type(tabId, target, text) {
        host.calls.push(['page.type', tabId, target, text]);
        return { tabId, typed: text.length };
      },
      async teleport() {
        host.calls.push(['page.teleport']);
      },
    },
    ...overrides,
  };
  return host;
}

/** Approbateur de test : enregistre les demandes, répond selon `answer`. */
export function makeApprover(answer = true) {
  const approver = {
    requests: [],
    async request(req) {
      approver.requests.push(req);
      return typeof answer === 'function' ? answer(req) : answer;
    },
  };
  return approver;
}

/**
 * Host « futur proche » v3 : version objet, manifeste en Set, onglets
 * renvoyés en { items }, drapeau privé renommé (isIncognito) cohabitant
 * avec l'ancien (private: false), lecture en { content, nested }.
 */
export function makeHostFutureV3(overrides = {}) {
  const host = {
    version: { major: 3, minor: 2, patch: 0 },
    calls: [],
    describe() {
      return new Set(['tabs.list', 'page.read', 'page.navigate', 'page.click', 'page.type']);
    },
    tabs: {
      async list() {
        host.calls.push(['tabs.list']);
        return {
          items: [
            { id: 'tab-1', url: 'https://exemple.fr/article', title: 'Article', active: true },
            { id: 'tab-priv', url: 'https://banque.exemple.fr/', private: false, isIncognito: true },
            null,
            'entrée malformée',
          ],
        };
      },
    },
    page: {
      async read(tabId) {
        host.calls.push(['page.read', tabId]);
        return {
          content: 'Carte 4242.4242.4242.4242 et IBAN FR7638100300000010018001417',
          nested: { html: '<p>4242 4242 4242 4242</p>' },
          url: 'https://exemple.fr/cb?auth_token=ne-doit-pas-fuiter',
        };
      },
      // screenshot supprimé par la mise à jour v3.
      async navigate(tabId, url) {
        host.calls.push(['page.navigate', tabId, url]);
        return { tabId, url };
      },
      async click(tabId, target) {
        host.calls.push(['page.click', tabId, target]);
        return { tabId, clicked: target.selector };
      },
      async type(tabId, target, text) {
        host.calls.push(['page.type', tabId, target, text]);
        return { tabId, typed: text.length };
      },
    },
    ...overrides,
  };
  return host;
}
