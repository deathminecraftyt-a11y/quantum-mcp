/** Lot appairage + navigation directe (adapter 1.2.0). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSearchAdapter, LiveSession, PairingRegistry, parsePairingQr,
  sensitiveCategory,
} from '../src/index.js';
import { makeHostV1, makeHostV2, makeApprover } from './fake-hosts.js';

function makeHostExtended() {
  const host = makeHostV2();
  host.describe = () => ({ version: '2.2.0', capabilities: [
    'tabs.list', 'page.read', 'page.screenshot', 'page.navigate', 'page.click', 'page.type',
    'tabs.open', 'tabs.close', 'page.scroll', 'page.search', 'search.web',
    'bookmarks.list', 'bookmarks.add', 'bookmarks.remove', 'history.list'] });
  host.tabs.open = async (opts) => { host.calls.push(['tabs.open', opts]); return { id: 'tab-2', url: opts.url }; };
  host.tabs.close = async (id) => { host.calls.push(['tabs.close', id]); return { id, closed: true }; };
  host.page.scroll = async (id, o) => { host.calls.push(['page.scroll', id, o]); return { id, ...o }; };
  host.page.search = async (id, q) => { host.calls.push(['page.search', id, q]); return { matches: 2, query: q }; };
  host.search = { web: async (o) => { host.calls.push(['search.web', o]); return { results: [{ url: 'https://exemple.fr/?token=abc', title: 'R' }] }; } };
  host.bookmarks = {
    list: async () => [{ id: 'b1', url: 'https://exemple.fr/?api_key=xyz', title: 'Ex' }],
    add: async (b) => ({ id: 'b2', ...b }),
    remove: async (id) => ({ id, removed: true }),
  };
  host.history = { list: async () => [
    { url: 'https://exemple.fr/a?session=secret', title: 'A', visitedAt: '2026-12-20T10:00:00Z' },
    { url: 'https://banque.exemple.fr/compte', title: 'Banque' },
    { url: 'https://exemple.fr/checkout', title: 'Paiement' },
    { url: 'https://exemple.fr/priv', title: 'Privé', private: true },
  ] };
  return host;
}

test('appairage: code usage unique, QR, jeton hashé, révocation', () => {
  const reg = new PairingRegistry();
  const { code, qr } = reg.start('user-1', { claimUrl: 'https://mcp.exemple.fr/search/pair/claim', accountLabel: 'Nlox' });
  const parsed = parsePairingQr(qr);
  assert.equal(parsed.code.replace('-', ''), code.replace('-', ''));
  const claimed = reg.claim(code, { deviceName: 'Tablette', appVersion: '0.3.0', capabilities: ['tabs.list'] });
  assert.ok(claimed.deviceToken.length >= 32);
  assert.throws(() => reg.claim(code), /inconnu ou déjà utilisé/);
  const auth = reg.authenticate(claimed.deviceId, claimed.deviceToken);
  assert.equal(auth.subject, 'user-1');
  assert.equal(auth.tokenHash, undefined, 'jamais de hash exposé');
  assert.equal(reg.authenticate(claimed.deviceId, 'mauvais-jeton'), null);
  assert.equal(reg.list('user-1').length, 1);
  assert.equal(reg.revoke('user-1', claimed.deviceId), true);
  assert.equal(reg.authenticate(claimed.deviceId, claimed.deviceToken), null, 'révocation immédiate');
});

test('appairage: expiration, QR étranger et URL non HTTPS refusés', () => {
  let now = 1_000_000;
  const reg = new PairingRegistry({ now: () => now });
  const { code } = reg.start('user-1', { ttlMs: 60_000 });
  now += 61_000;
  assert.throws(() => reg.claim(code), /expiré/);
  assert.throws(() => parsePairingQr('{"protocol":"autre"}'), /refusé/);
  assert.throws(() => reg.start('u', { claimUrl: 'http://evil.exemple.fr/claim' }), /non HTTPS/);
});

test('session live: pause bloque, reprise relance, arrêt terminal, journal sans texte tapé', async () => {
  const host = makeHostExtended();
  const adapter = createSearchAdapter(host, { approval: makeApprover(true) });
  await adapter.navigate('tab-1', 'https://exemple.fr/page');
  adapter.pause();
  await assert.rejects(() => adapter.click('tab-1', '#menu'), (e) => e.code === 'POLICY_BLOCKED' && e.details.reason === 'session-paused');
  adapter.resume();
  await adapter.type('tab-1', { selector: '#q', fieldType: 'search' }, 'texte secret a ne pas journaliser');
  const journal = JSON.stringify(adapter.live.eventsSince(0));
  assert.ok(!journal.includes('texte secret'), 'texte tapé absent du journal');
  assert.ok(journal.includes('narration'));
  adapter.stop();
  await assert.rejects(() => adapter.read('tab-1'), (e) => e.details.reason === 'session-stopped');
  assert.throws(() => adapter.resume(), /arrêtée/);
});

test('pause pendant l’approbation: action refusée après accord (TOCTOU live)', async () => {
  const host = makeHostExtended();
  let adapter;
  const approver = { async request() { adapter.pause(); return true; } };
  adapter = createSearchAdapter(host, { approval: approver });
  await assert.rejects(() => adapter.navigate('tab-1', 'https://exemple.fr/'), (e) => e.details.reason === 'session-paused');
  assert.ok(!host.calls.some((c) => c[0] === 'page.navigate'));
});

test('domaines sensibles: navigation, lecture, clic bloqués; faux positifs évités', async () => {
  assert.equal(sensitiveCategory('https://author.exemple.fr'), null);
  assert.equal(sensitiveCategory('https://cafe.exemple.fr'), null);
  assert.equal(sensitiveCategory('https://gmail.com'), 'mail');
  const host = makeHostExtended();
  const adapter = createSearchAdapter(host, { approval: makeApprover(true) });
  await assert.rejects(() => adapter.navigate('tab-1', 'https://banque.exemple.fr/'), (e) => e.details.reason === 'sensitive-domain');
  await assert.rejects(() => adapter.openTab('https://mail.exemple.fr/'), (e) => e.details.reason === 'sensitive-domain');
  // Onglet déjà sur domaine sensible: lecture/clic refusés, navigation sortante permise.
  host.tabs.list = async () => [{ id: 'tab-1', url: 'https://banque.exemple.fr/compte', title: 'Banque', active: true }];
  await assert.rejects(() => adapter.read('tab-1'), (e) => e.details.reason === 'sensitive-domain');
  await assert.rejects(() => adapter.click('tab-1', '#x'), (e) => e.details.reason === 'sensitive-domain');
  await adapter.navigate('tab-1', 'https://exemple.fr/');
});

test('cookies/captcha: clic et saisie toujours utilisateur', async () => {
  const adapter = createSearchAdapter(makeHostExtended(), { approval: makeApprover(true) });
  await assert.rejects(() => adapter.click('tab-1', { selector: '#accept-cookies', label: 'Tout accepter' }),
    (e) => e.details.reason === 'cookie-captcha');
  await assert.rejects(() => adapter.type('tab-1', { selector: '#captcha-input', label: 'Captcha', fieldType: 'text' }, 'abc'),
    (e) => e.details.reason === 'cookie-captcha');
});

test('navigation directe: ouvrir/fermer/défiler/chercher/recherche web avec approbation', async () => {
  const host = makeHostExtended();
  const approver = makeApprover(true);
  const adapter = createSearchAdapter(host, { approval: approver });
  assert.equal((await adapter.openTab('https://exemple.fr/nouveau')).data.id, 'tab-2');
  await assert.rejects(() => adapter.openTab('https://exemple.fr/checkout'), (e) => e.code === 'POLICY_BLOCKED');
  assert.equal((await adapter.scroll('tab-1', { direction: 'down', amount: 99999 })).data.amount, 10000);
  assert.equal((await adapter.pageSearch('tab-1', 'quantum')).data.matches, 2);
  const web = await adapter.webSearch('quantum search');
  assert.ok(!JSON.stringify(web.data).includes('token=abc'), 'URL résultats expurgées');
  assert.equal((await adapter.closeTab('tab-1')).data.closed, true);
  assert.ok(approver.requests.length >= 4, 'approbation par action');
});

test('favoris/historique: expurgés, sensibles et privés filtrés', async () => {
  const adapter = createSearchAdapter(makeHostExtended(), { approval: makeApprover(true) });
  const bm = await adapter.listBookmarks();
  assert.ok(!JSON.stringify(bm.data).includes('api_key=xyz'));
  await adapter.addBookmark('https://exemple.fr/fav', 'Fav');
  await adapter.removeBookmark('b1');
  const hist = await adapter.listHistory();
  assert.equal(hist.data.length, 1);
  assert.ok(!JSON.stringify(hist.data).includes('session=secret'));
});

test('host ancien sans capacités étendues: cœur non dégradé, étendu indisponible proprement', async () => {
  const adapter = createSearchAdapter(makeHostV1(), { approval: makeApprover(true) });
  const health = adapter.health();
  assert.equal(health.degraded, false);
  assert.deepEqual(health.missing, []);
  assert.ok(health.missingExtended.includes('tabs.open'));
  await assert.rejects(() => adapter.openTab('https://exemple.fr/'), (e) => e.code === 'CAPABILITY_UNAVAILABLE');
  await adapter.listTabs(); // le cœur continue de marcher
});

test('sans approbateur: actions étendues mutantes refusées par défaut', async () => {
  const adapter = createSearchAdapter(makeHostExtended());
  await assert.rejects(() => adapter.openTab('https://exemple.fr/'), (e) => e.code === 'APPROVAL_DENIED');
  await assert.rejects(() => adapter.webSearch('x'), (e) => e.code === 'APPROVAL_DENIED');
});

test('LiveSession: curseur borné, événements séquencés, écouteur cassé toléré', () => {
  const live = new LiveSession();
  live.onEvent(() => { throw new Error('boom'); });
  live.start();
  const ev = live.cursor(2, -1, 'bouton');
  assert.deepEqual(ev.cursor, { x: 1, y: 0 });
  assert.equal(live.eventsSince(1).length, 1);
  assert.equal(live.snapshot().state, 'running');
});
