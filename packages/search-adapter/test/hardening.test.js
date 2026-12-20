/**
 * Durcissement 1.1.0 — contournements trouvés en revue adversariale :
 * drapeau privé renommé, manifeste async/hostile, TOCTOU pendant
 * l'approbation, secrets dans les réponses host futures, options fautives.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createSearchAdapter,
  detectCapabilities,
  isPrivateTab,
  redactUrl,
  ADAPTER_VERSION,
} from '../src/index.js';
import { makeHostV2, makeHostFutureV3, makeApprover } from './fake-hosts.js';

const approveAll = () => makeApprover(true);

test('version adaptateur 1.2.0 (compat ascendante, ajouts seulement)', () => {
  assert.equal(ADAPTER_VERSION, '1.2.0');
});

test('privé : les drapeaux se combinent en OU (ancien false + nouveau true = privé)', () => {
  assert.equal(isPrivateTab({ private: false, incognito: true }), true);
  assert.equal(isPrivateTab({ private: false, isIncognito: true }), true);
  assert.equal(isPrivateTab({ browsingMode: 'incognito' }), true);
  assert.equal(isPrivateTab({ private: 'true' }), true);
  assert.equal(isPrivateTab({ private: false, incognito: false }), false);
  assert.equal(isPrivateTab(null), false);
});

test('host futur v3 : version objet, manifeste Set, {items}, privé renommé, malformés ignorés', async () => {
  const adapter = createSearchAdapter(makeHostFutureV3(), { approval: approveAll() });
  const health = adapter.health();
  assert.equal(health.hostVersion, '3.2.0');
  assert.equal(health.hostSupported, false); // majeur 3 non testé, toléré
  assert.deepEqual(health.missing, ['page.screenshot']);

  const tabs = await adapter.listTabs();
  assert.deepEqual(tabs.data.map((t) => t.id), ['tab-1']); // privé + malformés filtrés
  await assert.rejects(adapter.read('tab-priv'), (e) => e.reason === 'private-tab');
  assert.equal((await adapter.read('tab-1')).ok, true);
});

test('read futur : expurgation récursive (content, nested, url à jeton, carte à points, IBAN)', async () => {
  const adapter = createSearchAdapter(makeHostFutureV3(), { approval: approveAll() });
  const res = await adapter.read('tab-1');
  const serialized = JSON.stringify(res.data);
  assert.ok(!serialized.includes('4242'), serialized);
  assert.ok(!serialized.includes('FR7638100300000010018001417'), serialized);
  assert.ok(!serialized.includes('ne-doit-pas-fuiter'), serialized);
  assert.ok(serialized.includes('[carte masquée]'));
  assert.ok(serialized.includes('[iban masqué]'));
});

test('redactUrl : auth_token, fragment, URL illisible jamais rendue brute', () => {
  const a = redactUrl('https://x.fr/cb?auth_token=SECRET1&page=2#access_token=SECRET2');
  assert.ok(!a.includes('SECRET1') && !a.includes('SECRET2') && a.includes('page=2'), a);
  const b = redactUrl('//x.fr/?token=SECRET3');
  assert.ok(!b.includes('SECRET3'), b);
  assert.equal(redactUrl('ht!tp://[invalide?token=SECRET4'), '[url masquée]');
});

test('type/click : variantes accentuées et séparateurs (mot de passe, mdp, valider ma commande)', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(
    adapter.type('tab-1', { selector: '#f1', label: 'Mot de passe' }, 'x'),
    (e) => e.reason === 'password-field',
  );
  await assert.rejects(adapter.type('tab-1', '#mdp', 'x'), (e) => e.reason === 'password-field');
  await assert.rejects(
    adapter.type('tab-1', { selector: '#f2', label: 'Numéro de carte' }, 'x'),
    (e) => e.reason === 'payment-field',
  );
  await assert.rejects(
    adapter.click('tab-1', { selector: '#b', label: 'Valider ma commande' }),
    (e) => e.reason === 'payment-action',
  );
  await assert.rejects(
    adapter.click('tab-1', { selector: '#b2', label: 'Se connecter' }),
    (e) => e.reason === 'credential-action',
  );
  // Pas de faux positif : sigle court dans un mot, « régler » = paramètres.
  assert.equal(
    (await adapter.click('tab-1', { selector: '#footprint', label: 'Régler les paramètres' })).ok,
    true,
  );
});

test('type : carte à points et IBAN espacé bloqués quel que soit le champ', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(
    adapter.type('tab-1', '#q', '4242.4242.4242.4242'),
    (e) => e.reason === 'payment-secret',
  );
  await assert.rejects(
    adapter.type('tab-1', '#q', 'FR76 3810 0300 0000 1001 8001 417'),
    (e) => e.reason === 'payment-secret',
  );
});

test('page de paiement courante : click/type/screenshot bloqués, lecture expurgée et sortie permises', async () => {
  const host = makeHostV2();
  host.tabs.list = async () => [{ id: 'tab-1', url: 'https://boutique.fr/checkout', title: 'Paiement' }];
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  await assert.rejects(adapter.click('tab-1', '#menu'), (e) => e.reason === 'payment-page');
  await assert.rejects(adapter.type('tab-1', { selector: '#q', fieldType: 'text' }, 'bonjour'), (e) => e.reason === 'payment-page');
  await assert.rejects(adapter.screenshot('tab-1'), (e) => e.reason === 'payment-page');
  assert.equal((await adapter.read('tab-1')).ok, true);
  assert.equal((await adapter.navigate('tab-1', 'https://exemple.fr/')).ok, true);
});

test('TOCTOU : onglet devenu privé pendant l’approbation => action refusée, host non appelé', async () => {
  const host = makeHostV2();
  let priv = false;
  host.tabs.list = async () => [{ id: 'tab-1', url: 'https://exemple.fr/', private: priv }];
  const adapter = createSearchAdapter(host, {
    approval: async () => { priv = true; return true; },
  });
  await assert.rejects(adapter.click('tab-1', '#x'), (e) => e.reason === 'private-tab');
  assert.ok(!host.calls.some(([n]) => n === 'page.click'));
});

test('options fautives rejetées à la construction (typo ne désactive plus l’approbation)', () => {
  assert.throws(
    () => createSearchAdapter(makeHostV2(), { requireApprovalFor: ['navigte'] }),
    /requireApprovalFor/,
  );
  assert.throws(
    () => createSearchAdapter(makeHostV2(), { approvalTimeoutMs: 0 }),
    /approvalTimeoutMs/,
  );
  assert.throws(
    () => createSearchAdapter(makeHostV2(), { maxTypeLength: -1 }),
    /maxTypeLength/,
  );
});

test('approbateur qui jette : refus typé sans fuite de son message', async () => {
  const adapter = createSearchAdapter(makeHostV2(), {
    approval: async () => { throw new Error('détail interne secret'); },
  });
  await assert.rejects(adapter.click('tab-1', '#x'), (e) => {
    assert.equal(e.code, 'APPROVAL_DENIED');
    assert.equal(e.reason, 'approver-error');
    assert.ok(!e.message.includes('secret'));
    return true;
  });
});

test('navigate : la demande d’approbation et la réponse ne contiennent pas le jeton d’URL', async () => {
  const approver = makeApprover(true);
  const adapter = createSearchAdapter(makeHostV2(), { approval: approver });
  const res = await adapter.navigate('tab-1', 'https://exemple.fr/cb?token=SECRET5&page=1');
  assert.ok(!JSON.stringify(approver.requests).includes('SECRET5'));
  assert.ok(!JSON.stringify(res.data).includes('SECRET5'));
});

test('host hostile : getter qui jette et manifeste async rejeté ne crashent pas', async () => {
  const evil = {
    version: '3.0.0',
    describe: async () => { throw new Error('async boom'); },
    listTabs: async () => [{ id: 'tab-1', url: 'https://exemple.fr/' }],
  };
  Object.defineProperty(evil, 'page', { get() { throw new Error('getter boom'); } });
  const probe = detectCapabilities(evil);
  assert.equal(probe.capabilities['tabs.list'].available, true);
  const adapter = createSearchAdapter(evil, { approval: approveAll() });
  assert.equal((await adapter.listTabs()).ok, true);
  // Laisser une éventuelle unhandled rejection se manifester : le test
  // échouerait au niveau du processus si la promesse n'était pas neutralisée.
  await new Promise((resolve) => setTimeout(resolve, 30));
});

test('erreur ordinaire « element removed » ne marque pas la capacité comme perdue', async () => {
  const host = makeHostV2();
  host.page.click = async () => { throw new Error('element removed from DOM'); };
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  await assert.rejects(adapter.click('tab-1', '#x'), /removed from DOM/);
  assert.ok(!adapter.health().missing.includes('page.click'));
});

test('capacité refusée en chaîne (« NOT_SUPPORTED ») traitée comme perdue', async () => {
  const host = makeHostV2();
  // eslint-disable-next-line no-throw-literal
  host.page.screenshot = async () => { throw 'NOT_SUPPORTED'; };
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  await assert.rejects(adapter.screenshot('tab-1'), (e) => e.code === 'CAPABILITY_UNAVAILABLE');
  assert.ok(adapter.health().missing.includes('page.screenshot'));
});
