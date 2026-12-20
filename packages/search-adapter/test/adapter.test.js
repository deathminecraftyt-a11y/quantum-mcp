import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createSearchAdapter,
  detectCapabilities,
  CapabilityUnavailableError,
  PolicyBlockedError,
  ApprovalError,
  ADAPTER_VERSION,
} from '../src/index.js';
import { makeHostV1, makeHostV2, makeHostFuture, makeApprover } from './fake-hosts.js';

const approveAll = () => makeApprover(true);

// ------------------------------------------------------------ feature detection

test('v1 plat : toutes les capacités détectées, version supportée', () => {
  const probe = detectCapabilities(makeHostV1());
  assert.equal(probe.adapterVersion, ADAPTER_VERSION);
  assert.equal(probe.hostMajor, 1);
  assert.equal(probe.supported, true);
  assert.equal(probe.degraded, false);
  assert.deepEqual(probe.missing, []);
  assert.equal(probe.capabilities['tabs.list'].via, 'listTabs');
  assert.equal(probe.capabilities['page.type'].via, 'typeText');
});

test('v2 namespaces + manifeste : capacités détectées via tabs/page', () => {
  const probe = detectCapabilities(makeHostV2());
  assert.equal(probe.hostMajor, 2);
  assert.equal(probe.supported, true);
  assert.equal(probe.degraded, false);
  assert.equal(probe.capabilities['page.read'].via, 'page.read');
  assert.equal(probe.capabilities['page.read'].declared, true);
});

test('host futur v99 : version non supportée signalée, capacités reconnues utilisables', async () => {
  const adapter = createSearchAdapter(makeHostFuture(), { approval: approveAll() });
  const health = adapter.health();
  assert.equal(health.hostSupported, false);
  assert.equal(health.degraded, true);
  assert.deepEqual(health.missing.sort(), ['page.click', 'page.screenshot']);
  assert.ok(health.warnings.some((w) => w.includes('99')));
  // screenshot déclarée mais fonction absente => avertissement explicite
  assert.ok(health.warnings.some((w) => w.includes('page.screenshot') && w.includes('déclarée')));

  // Le reste fonctionne malgré la dégradation.
  const read = await adapter.read('tab-1');
  assert.equal(read.ok, true);
  assert.equal(read.data.text, 'Contenu futur');
  assert.equal(read.meta.degraded, true);
  const nav = await adapter.navigate('tab-1', 'https://exemple.fr/nouveau');
  assert.equal(nav.ok, true);
});

test('host futur : capacité supprimée => erreur typée, pas de crash', async () => {
  const adapter = createSearchAdapter(makeHostFuture(), { approval: approveAll() });
  await assert.rejects(adapter.screenshot('tab-1'), (err) => {
    assert.ok(err instanceof CapabilityUnavailableError);
    assert.equal(err.code, 'CAPABILITY_UNAVAILABLE');
    assert.equal(err.capability, 'page.screenshot');
    assert.equal(err.details.degraded, true);
    return true;
  });
  await assert.rejects(adapter.click('tab-1', '#bouton'), CapabilityUnavailableError);
});

test('mise à jour en cours de session : fonction retirée détectée à l’appel suivant', async () => {
  const host = makeHostV2();
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  assert.equal((await adapter.screenshot('tab-1')).ok, true);
  delete host.page.screenshot; // la MAJ du navigateur retire la capacité
  await assert.rejects(adapter.screenshot('tab-1'), CapabilityUnavailableError);
  assert.equal((await adapter.read('tab-1')).ok, true); // le reste vit toujours
});

test('host qui refuse une capacité à l’exécution : marquée perdue, échec rapide ensuite', async () => {
  const host = makeHostV2();
  let screenshotCalls = 0;
  host.page.screenshot = async () => {
    screenshotCalls += 1;
    const err = new Error('Screenshot no longer supported');
    err.code = 'NOT_SUPPORTED';
    throw err;
  };
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  await assert.rejects(adapter.screenshot('tab-1'), (err) => {
    assert.ok(err instanceof CapabilityUnavailableError);
    assert.equal(err.details.reason, 'removed-by-host');
    return true;
  });
  await assert.rejects(adapter.screenshot('tab-1'), CapabilityUnavailableError);
  assert.equal(screenshotCalls, 1); // pas de second appel au host
  assert.ok(adapter.health().missing.includes('page.screenshot'));
  adapter.reset();
  assert.ok(!adapter.health().missing.includes('page.screenshot'));
});

test('host vide ou partiel : construction OK, dégradation propre', async () => {
  const adapter = createSearchAdapter({}, { approval: approveAll() });
  const health = adapter.health();
  assert.equal(health.ok, false);
  assert.equal(health.missing.length, 6);
  await assert.rejects(adapter.listTabs(), CapabilityUnavailableError);
  assert.throws(() => createSearchAdapter(null), /Host/);
});

test('manifeste qui jette : détection survit', () => {
  const host = makeHostV1({ describe() { throw new Error('boom'); } });
  const probe = detectCapabilities(host);
  assert.equal(probe.degraded, false);
});

// ------------------------------------------------------------------ onglets

test('listTabs : onglet privé filtré, paramètres sensibles masqués', async () => {
  for (const make of [makeHostV1, makeHostV2]) {
    const adapter = createSearchAdapter(make(), { approval: approveAll() });
    const res = await adapter.listTabs();
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, 'tab-1');
    assert.ok(!res.data[0].url.includes('secret123'));
    assert.ok(res.data[0].url.includes('page=2'));
    assert.equal(res.meta.privateTabsHidden, 1);
  }
});

test('onglet privé : read/screenshot/navigate/click/type tous bloqués, host jamais appelé pour l’action', async () => {
  const host = makeHostV2();
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  const attempts = [
    () => adapter.read('tab-priv'),
    () => adapter.screenshot('tab-priv'),
    () => adapter.navigate('tab-priv', 'https://exemple.fr/'),
    () => adapter.click('tab-priv', '#x'),
    () => adapter.type('tab-priv', { selector: '#q', fieldType: 'text' }, 'bonjour'),
  ];
  for (const attempt of attempts) {
    await assert.rejects(attempt(), (err) => {
      assert.ok(err instanceof PolicyBlockedError);
      assert.equal(err.reason, 'private-tab');
      return true;
    });
  }
  assert.ok(host.calls.every(([name]) => name === 'tabs.list'));
});

test('onglet introuvable bloqué ; sans tabs.list, strict par défaut refuse, opt-out explicite signale non vérifié', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(adapter.read('tab-inexistant'), (err) => err.reason === 'tab-not-found');

  const noTabs = makeHostV2();
  delete noTabs.tabs;
  const lax = createSearchAdapter(noTabs, { approval: approveAll(), strictPrivacy: false });
  const res = await lax.read('tab-1');
  assert.equal(res.meta.privacyVerified, false);

  const strict = createSearchAdapter(noTabs, { approval: approveAll(), strictPrivacy: true });
  await assert.rejects(strict.read('tab-1'), (err) => err.reason === 'privacy-unverifiable');
});

test('tabs.list retirée à l’exécution : read dégrade (non vérifié), strict refuse', async () => {
  const makeBroken = () => {
    const host = makeHostV2();
    host.tabs.list = async () => {
      const err = new Error('tabs removed');
      err.code = 'CAPABILITY_REMOVED';
      throw err;
    };
    return host;
  };
  const lax = createSearchAdapter(makeBroken(), { approval: approveAll(), strictPrivacy: false });
  const res = await lax.read('tab-1');
  assert.equal(res.ok, true);
  assert.equal(res.meta.privacyVerified, false);
  await assert.rejects(lax.listTabs(), CapabilityUnavailableError);

  const strict = createSearchAdapter(makeBroken(), { approval: approveAll(), strictPrivacy: true });
  await assert.rejects(strict.read('tab-1'), (err) => err.reason === 'privacy-unverifiable');
});

// ------------------------------------------------------- mot de passe / paiement

test('type : champ mot de passe et OTP bloqués, même avec approbation', async () => {
  const host = makeHostV2();
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  const targets = [
    { selector: '#pwd', fieldType: 'password' },
    { selector: 'input[name="password"]' },
    { selector: '#otp', autocomplete: 'one-time-code' },
    '#mot-de-passe',
  ];
  for (const target of targets) {
    await assert.rejects(adapter.type('tab-1', target, 'secret'), (err) => {
      assert.ok(err instanceof PolicyBlockedError);
      assert.equal(err.reason, 'password-field');
      return true;
    });
  }
  assert.ok(!host.calls.some(([n]) => n === 'page.type'));
});

test('type : champ paiement et texte carte/IBAN bloqués', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(
    adapter.type('tab-1', { selector: '#cc', autocomplete: 'cc-number' }, '4242'),
    (err) => err.reason === 'payment-field',
  );
  await assert.rejects(
    adapter.type('tab-1', '#commentaire', 'ma carte 4242 4242 4242 4242 merci'),
    (err) => err.reason === 'payment-secret',
  );
  await assert.rejects(
    adapter.type('tab-1', '#commentaire', 'IBAN FR7638100300000010018001417'),
    (err) => err.reason === 'payment-secret',
  );
  // Un nombre ordinaire non-Luhn passe.
  const ok = await adapter.type('tab-1', { selector: '#q', fieldType: 'text' }, 'commande 1234 5678');
  assert.equal(ok.ok, true);
});

test('click : bouton payer/commander bloqué, clic ordinaire OK', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(
    adapter.click('tab-1', { selector: '#pay', label: 'Payer maintenant' }),
    (err) => err.reason === 'payment-action',
  );
  await assert.rejects(adapter.click('tab-1', '#checkout-btn'), (err) => err.reason === 'payment-action');
  assert.equal((await adapter.click('tab-1', { selector: '#menu', label: 'Menu' })).ok, true);
});

test('navigate : schémas interdits, identifiants embarqués, page de paiement bloqués', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll() });
  await assert.rejects(adapter.navigate('tab-1', 'javascript:alert(1)'), (e) => e.reason === 'url-scheme');
  await assert.rejects(adapter.navigate('tab-1', 'file:///etc/passwd'), (e) => e.reason === 'url-scheme');
  await assert.rejects(adapter.navigate('tab-1', 'https://user:pass@exemple.fr/'), (e) => e.reason === 'url-credentials');
  await assert.rejects(adapter.navigate('tab-1', 'https://boutique.fr/checkout'), (e) => e.reason === 'payment-page');
  await assert.rejects(adapter.navigate('tab-1', 'pas une url'), (e) => e.code === 'VALIDATION_ERROR');
  assert.equal((await adapter.navigate('tab-1', 'https://exemple.fr/ok')).ok, true);
});

test('read : numéro de carte présent dans la page masqué', async () => {
  const adapter = createSearchAdapter(makeHostV1(), { approval: approveAll() });
  const res = await adapter.read('tab-1');
  assert.ok(!res.data.text.includes('4242'));
  assert.ok(res.data.text.includes('[carte masquée]'));
});

// ---------------------------------------------------------------- approbations

test('actions mutantes sans approbateur : refusées par défaut, lecture libre', async () => {
  const host = makeHostV2();
  const adapter = createSearchAdapter(host); // aucun approbateur
  assert.equal((await adapter.read('tab-1')).ok, true);
  assert.equal((await adapter.listTabs()).ok, true);
  for (const attempt of [
    () => adapter.navigate('tab-1', 'https://exemple.fr/'),
    () => adapter.click('tab-1', '#x'),
    () => adapter.type('tab-1', { selector: '#q', fieldType: 'text' }, 'salut'),
  ]) {
    await assert.rejects(attempt(), (err) => {
      assert.ok(err instanceof ApprovalError);
      assert.equal(err.reason, 'no-approver');
      return true;
    });
  }
  assert.ok(!host.calls.some(([n]) => ['page.navigate', 'page.click', 'page.type'].includes(n)));
});

test('approbation refusée : action non exécutée ; demande sans texte tapé', async () => {
  const host = makeHostV2();
  const approver = makeApprover({ approved: false, reason: 'non' });
  const adapter = createSearchAdapter(host, { approval: approver });
  await assert.rejects(adapter.type('tab-1', { selector: '#q', fieldType: 'text' }, 'texte confidentiel'), ApprovalError);
  assert.equal(approver.requests.length, 1);
  const req = approver.requests[0];
  assert.equal(req.action, 'type');
  assert.equal(req.textLength, 'texte confidentiel'.length);
  assert.ok(!JSON.stringify(req).includes('texte confidentiel'));
  assert.ok(!host.calls.some(([n]) => n === 'page.type'));
});

test('approbation de session : une seule demande par action+origine', async () => {
  const approver = makeApprover({ approved: true, scope: 'session' });
  const adapter = createSearchAdapter(makeHostV2(), { approval: approver });
  await adapter.click('tab-1', '#a');
  await adapter.click('tab-1', '#b');
  assert.equal(approver.requests.length, 1);
  await adapter.type('tab-1', { selector: '#q', fieldType: 'text' }, 'salut'); // autre action => nouvelle demande
  assert.equal(approver.requests.length, 2);
});

test('approbation expirée : timeout typé', async () => {
  const adapter = createSearchAdapter(makeHostV2(), {
    approval: () => new Promise(() => {}), // ne répond jamais
    approvalTimeoutMs: 20,
  });
  await assert.rejects(adapter.click('tab-1', '#x'), (err) => {
    assert.ok(err instanceof ApprovalError);
    assert.equal(err.reason, 'timeout');
    return true;
  });
});

test('approvalMode never : explicite, mais les blocages durs restent', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approvalMode: 'never' });
  assert.equal((await adapter.click('tab-1', '#menu')).ok, true);
  await assert.rejects(adapter.click('tab-1', { selector: '#p', label: 'Payer' }), PolicyBlockedError);
  await assert.rejects(adapter.read('tab-priv'), PolicyBlockedError);
});

test('requireApprovalFor personnalisé : lecture aussi soumise', async () => {
  const approver = makeApprover(false);
  const adapter = createSearchAdapter(makeHostV2(), {
    approval: approver,
    requireApprovalFor: ['read', 'navigate', 'click', 'type'],
  });
  await assert.rejects(adapter.read('tab-1'), ApprovalError);
});

// -------------------------------------------------------------------- divers

test('enveloppe de réponse : ok/action/capability/meta versionnée', async () => {
  const adapter = createSearchAdapter(makeHostV1(), { approval: approveAll() });
  const res = await adapter.navigate('tab-1', 'https://exemple.fr/x');
  assert.equal(res.ok, true);
  assert.equal(res.action, 'navigate');
  assert.equal(res.capability, 'page.navigate');
  assert.equal(res.meta.adapterVersion, ADAPTER_VERSION);
  assert.equal(res.meta.hostVersion, '1.4.0');
  assert.equal(res.meta.privacyVerified, true);
});

test('validations : tabId, cible, longueur de texte', async () => {
  const adapter = createSearchAdapter(makeHostV2(), { approval: approveAll(), maxTypeLength: 5 });
  await assert.rejects(adapter.read(''), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(adapter.click('tab-1', ''), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(adapter.type('tab-1', '#q', 'trop long'), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(adapter.type('tab-1', '#q', 42), (e) => e.code === 'VALIDATION_ERROR');
});

test('erreur host ordinaire : propagée telle quelle (pas masquée en dégradation)', async () => {
  const host = makeHostV2();
  host.page.read = async () => { throw new Error('réseau coupé'); };
  const adapter = createSearchAdapter(host, { approval: approveAll() });
  await assert.rejects(adapter.read('tab-1'), /réseau coupé/);
  assert.ok(!adapter.health().missing.includes('page.read'));
});
