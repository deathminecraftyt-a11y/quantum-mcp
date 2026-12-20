// Durcissement QA sécurité 2026-12-20 : SSRF navigateur + saisie fail-closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertNavigableUrl, assertTypeTargetAllowed, isPrivateHost } from '../src/policy.js';

test('navigation loopback/LAN/métadonnées/ULA bloquée, publique OK', () => {
  for (const url of [
    'http://127.0.0.1:8787/admin', 'http://192.168.1.1/', 'http://10.0.0.5/',
    'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/', 'http://[fd00::1]/', 'http://[fe80::1]/',
    'http://localhost:3000/', 'https://nas.local/', 'https://intranet/',
    'http://100.64.0.1/', 'http://0.0.0.0/', 'http://2130706433/',
  ]) assert.throws(() => assertNavigableUrl(url), undefined, url);
  assert.ok(assertNavigableUrl('https://exemple.fr/page'));
  assert.equal(isPrivateHost('8.8.8.8'), false);
});

test('saisie : type inconnu refusé, type vérifié sûr accepté, password toujours bloqué', () => {
  assert.throws(() => assertTypeTargetAllowed({ selector: '#f1' }), (e) => e.reason === 'unknown-field-type');
  assert.throws(() => assertTypeTargetAllowed('#q'), (e) => e.reason === 'unknown-field-type');
  assertTypeTargetAllowed({ selector: '#q', fieldType: 'text' });
  assertTypeTargetAllowed({ selector: '#q', fieldType: 'textarea' });
  assert.throws(() => assertTypeTargetAllowed({ selector: '#p', fieldType: 'password' }),
    (e) => e.reason === 'password-field');
});
