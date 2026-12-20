import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  PROTOCOL_VERSION,
  compareVersions,
  formatVersion,
  isValidVersion,
  negotiateFromList,
  negotiateHandshake,
  negotiateVersion,
  parseVersion,
  satisfiesRange,
} from '../src/index.js';

function assertCode(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}

describe('parseVersion', () => {
  test('parses a plain release', () => {
    assert.deepEqual(parseVersion('2.3.4'), {
      major: 2, minor: 3, patch: 4, prerelease: [], build: null,
    });
  });

  test('parses prerelease and build metadata', () => {
    const parsed = parseVersion('1.0.0-alpha.1+build.42');
    assert.deepEqual(parsed.prerelease, ['alpha', 1]);
    assert.equal(parsed.build, 'build.42');
    assert.equal(formatVersion(parsed), '1.0.0-alpha.1');
  });

  test('rejects malformed versions with INVALID_VERSION', () => {
    for (const bad of ['1', '1.2', 'v1.2.3', '01.2.3', '1.2.x', '', 'a.b.c', null, 123, undefined]) {
      assertCode(() => parseVersion(bad), 'INVALID_VERSION');
      assert.equal(isValidVersion(bad), false);
    }
  });

  test('PROTOCOL_VERSION is valid semver', () => {
    assert.equal(isValidVersion(PROTOCOL_VERSION), true);
  });
});

describe('compareVersions', () => {
  test('orders by major, minor, patch', () => {
    assert.equal(compareVersions('1.0.0', '2.0.0'), -1);
    assert.equal(compareVersions('2.1.0', '2.0.9'), 1);
    assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  });

  test('prerelease precedence follows semver', () => {
    assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), -1);
    assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
    assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
    assert.equal(compareVersions('1.0.0-beta', '1.0.0-beta.2'), -1);
    assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  });

  test('build metadata is ignored', () => {
    assert.equal(compareVersions('1.0.0+aaa', '1.0.0+bbb'), 0);
  });
});

describe('satisfiesRange', () => {
  test('exact, wildcard and partial ranges', () => {
    assert.equal(satisfiesRange('1.2.3', '1.2.3'), true);
    assert.equal(satisfiesRange('1.2.4', '1.2.3'), false);
    assert.equal(satisfiesRange('9.9.9', '*'), true);
    assert.equal(satisfiesRange('1.9.0', '1.x'), true);
    assert.equal(satisfiesRange('2.0.0', '1.x'), false);
    assert.equal(satisfiesRange('1.2.9', '1.2.x'), true);
    assert.equal(satisfiesRange('1.3.0', '1.2.x'), false);
  });

  test('comparators and AND / OR', () => {
    assert.equal(satisfiesRange('1.5.0', '>=1.0.0 <2.0.0'), true);
    assert.equal(satisfiesRange('2.0.0', '>=1.0.0 <2.0.0'), false);
    assert.equal(satisfiesRange('3.0.0', '<1.0.0 || >=3.0.0'), true);
    assert.equal(satisfiesRange('2.0.0', '<1.0.0 || >=3.0.0'), false);
  });

  test('caret and tilde', () => {
    assert.equal(satisfiesRange('1.9.9', '^1.2.3'), true);
    assert.equal(satisfiesRange('2.0.0', '^1.2.3'), false);
    assert.equal(satisfiesRange('1.2.2', '^1.2.3'), false);
    assert.equal(satisfiesRange('0.2.9', '^0.2.3'), true);
    assert.equal(satisfiesRange('0.3.0', '^0.2.3'), false);
    assert.equal(satisfiesRange('0.0.3', '^0.0.3'), true);
    assert.equal(satisfiesRange('0.0.4', '^0.0.3'), false);
    assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
    assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
    assert.equal(satisfiesRange('1.9.0', '~1'), true);
    assert.equal(satisfiesRange('2.0.0', '~1'), false);
  });

  test('malformed range throws INVALID_VERSION', () => {
    assertCode(() => satisfiesRange('1.0.0', 'not-a-range'), 'INVALID_VERSION');
    assertCode(() => satisfiesRange('1.0.0', ''), 'INVALID_VERSION');
  });
});

describe('negotiateVersion', () => {
  test('exact match', () => {
    const result = negotiateVersion(PROTOCOL_VERSION);
    assert.equal(result.version, PROTOCOL_VERSION);
    assert.equal(result.direction, 'exact');
    assert.equal(result.compatible, true);
  });

  test('backward compatibility: older minor of same major', () => {
    const result = negotiateVersion('2.0.0', { localVersion: '2.3.1' });
    assert.equal(result.version, '2.0.0');
    assert.equal(result.direction, 'backward');
  });

  test('forward compatibility: newer minor of same major speaks local version', () => {
    const result = negotiateVersion('2.9.0', { localVersion: '2.3.1' });
    assert.equal(result.version, '2.3.1');
    assert.equal(result.direction, 'forward');
  });

  test('older major served through supportedMajors (downgrade)', () => {
    const result = negotiateVersion('1.4.2', { localVersion: '2.0.0' });
    assert.equal(result.version, '1.4.2');
    assert.equal(result.direction, 'backward');
  });

  test('newer unsupported major is incompatible', () => {
    assertCode(() => negotiateVersion('3.0.0', { localVersion: '2.0.0' }), 'INCOMPATIBLE_VERSION');
    assertCode(
      () => negotiateVersion('1.0.0', { localVersion: '2.0.0', supportedMajors: [2] }),
      'INCOMPATIBLE_VERSION',
    );
  });

  test('incompatible error carries stable details', () => {
    try {
      negotiateVersion('3.0.0', { localVersion: '2.0.0' });
      assert.fail('should have thrown');
    } catch (error) {
      assert.equal(error.code, 'INCOMPATIBLE_VERSION');
      assert.equal(error.details.localVersion, '2.0.0');
      assert.equal(error.details.remoteVersion, '3.0.0');
      assert.deepEqual(error.details.supportedMajors, [1, 2]);
    }
  });

  test('prerelease only negotiates with itself', () => {
    assert.equal(negotiateVersion('2.0.0-rc.1', { localVersion: '2.0.0-rc.1' }).direction, 'exact');
    assertCode(() => negotiateVersion('2.0.0-rc.1', { localVersion: '2.0.0' }), 'INCOMPATIBLE_VERSION');
  });

  test('malformed remote version throws INVALID_VERSION', () => {
    assertCode(() => negotiateVersion('banana'), 'INVALID_VERSION');
  });
});

describe('negotiateFromList', () => {
  test('picks the highest mutually speakable version', () => {
    const result = negotiateFromList(['1.0.0', '2.5.0', '3.0.0'], { localVersion: '2.1.0' });
    assert.equal(result.version, '2.1.0');
    assert.equal(result.remoteVersion, '2.5.0');
  });

  test('falls back to an older supported major', () => {
    const result = negotiateFromList(['3.0.0', '1.2.0'], { localVersion: '2.0.0' });
    assert.equal(result.version, '1.2.0');
    assert.equal(result.direction, 'backward');
  });

  test('no compatible version throws INCOMPATIBLE_VERSION', () => {
    assertCode(() => negotiateFromList(['3.0.0', '4.0.0']), 'INCOMPATIBLE_VERSION');
  });

  test('empty list throws INVALID_ARGUMENT, malformed entry INVALID_VERSION', () => {
    assertCode(() => negotiateFromList([]), 'INVALID_ARGUMENT');
    assertCode(() => negotiateFromList(['2.0.0', 'oops']), 'INVALID_VERSION');
  });
});

describe('negotiateHandshake', () => {
  test('intersects capabilities and ignores unknown ones', () => {
    const result = negotiateHandshake(
      { version: '2.0.0', capabilities: ['tools', 'future.thing', 'resources'] },
      { capabilities: ['resources', 'tools', 'prompts'] },
    );
    assert.equal(result.version, '2.0.0');
    assert.deepEqual(result.capabilities, ['resources', 'tools']);
  });

  test('accepts a versions list', () => {
    const result = negotiateHandshake({ versions: ['1.0.0', '2.0.0'] });
    assert.equal(result.version, PROTOCOL_VERSION);
    assert.deepEqual(result.capabilities, []);
  });
});
