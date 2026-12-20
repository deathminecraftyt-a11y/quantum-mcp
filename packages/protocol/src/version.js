/**
 * Protocol versioning (semver 2.0.0) and compatibility negotiation.
 *
 * Compatibility rules
 * -------------------
 * - Same major: compatible in both directions.
 *     * remote older  -> backward compatibility (new peer serves old peer)
 *     * remote newer  -> forward compatibility  (old peer accepts new peer,
 *                        unknown minor/patch additions must be ignored)
 *   The negotiated version is the lower of the two, so neither side is
 *   ever asked to speak a version newer than itself.
 * - Different major: incompatible, unless the remote major is explicitly
 *   listed in `supportedMajors` (the local implementation ships a
 *   translation layer for it). The negotiated version is then the remote
 *   version, and the direction is "backward" (remote older major) or
 *   "forward" (remote newer major).
 * - Prerelease versions only negotiate with the exact same version.
 */

import { ErrorCodes, ProtocolError } from './errors.js';

/** Current protocol version implemented by this package. */
export const PROTOCOL_VERSION = '2.0.0';

/** Registry snapshot format version produced by this package. */
export const REGISTRY_VERSION = 2;

/**
 * Majors this implementation can talk to via translation, in addition to
 * its own major. 1.x peers are served by downgrading to their version.
 */
export const SUPPORTED_MAJORS = Object.freeze([1, 2]);

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * Parse a semver string.
 * @returns {{major:number, minor:number, patch:number,
 *            prerelease:Array<string|number>, build:string|null}} frozen
 * @throws {ProtocolError} INVALID_VERSION
 */
export function parseVersion(version) {
  if (typeof version !== 'string') {
    throw new ProtocolError(ErrorCodes.INVALID_VERSION, 'Version must be a string', {
      received: version === null ? 'null' : typeof version,
    });
  }
  const match = SEMVER_RE.exec(version.trim());
  if (!match) {
    throw new ProtocolError(ErrorCodes.INVALID_VERSION, `Not a semantic version: ${version}`, { version });
  }
  const prerelease = match[4]
    ? match[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id))
    : [];
  return Object.freeze({
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: Object.freeze(prerelease),
    build: match[5] ?? null,
  });
}

export function isValidVersion(version) {
  try {
    parseVersion(version);
    return true;
  } catch {
    return false;
  }
}

/** Canonical string form (build metadata dropped, per semver precedence). */
export function formatVersion(parsed) {
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease.length ? `${base}-${parsed.prerelease.join('.')}` : base;
}

function asParsed(version) {
  return typeof version === 'string' ? parseVersion(version) : version;
}

/**
 * Semver precedence comparison. Build metadata is ignored.
 * @returns {-1|0|1}
 */
export function compareVersions(a, b) {
  const va = asParsed(a);
  const vb = asParsed(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (va[key] !== vb[key]) return va[key] < vb[key] ? -1 : 1;
  }
  const pa = va.prerelease;
  const pb = vb.prerelease;
  if (pa.length === 0 && pb.length === 0) return 0;
  if (pa.length === 0) return 1; // release > prerelease
  if (pb.length === 0) return -1;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.length) return -1; // shorter prerelease list is lower
    if (i >= pb.length) return 1;
    const xa = pa[i];
    const xb = pb[i];
    if (xa === xb) continue;
    if (typeof xa === 'number' && typeof xb === 'number') return xa < xb ? -1 : 1;
    if (typeof xa === 'number') return -1; // numeric < alphanumeric
    if (typeof xb === 'number') return 1;
    return xa < xb ? -1 : 1;
  }
  return 0;
}

export function versionsEqual(a, b) {
  return compareVersions(a, b) === 0;
}

/**
 * Range check. Supported syntax (space = AND, `||` = OR):
 *   *  x  1.x  1.2.x  1.2.3  =1.2.3  > >= < <=  ^1.2.3  ~1.2.3  ~1.2  ~1
 * @throws {ProtocolError} INVALID_VERSION on a malformed range
 */
export function satisfiesRange(version, range) {
  const parsed = asParsed(version);
  if (typeof range !== 'string' || range.trim() === '') {
    throw new ProtocolError(ErrorCodes.INVALID_VERSION, 'Range must be a non-empty string', { range });
  }
  return range.split('||').some((alternative) =>
    alternative.trim().split(/\s+/).every((comparator) => satisfiesComparator(parsed, comparator, range)),
  );
}

function satisfiesComparator(parsed, comparator, range) {
  if (comparator === '*' || comparator === 'x' || comparator === 'X') return true;

  const partial = /^([~^<>=]*)(0|[1-9]\d*)(?:\.(0|[1-9]\d*|x|X|\*))?(?:\.(0|[1-9]\d*|x|X|\*))?(?:-([0-9a-zA-Z-.]+))?$/.exec(comparator);
  if (!partial) {
    throw new ProtocolError(ErrorCodes.INVALID_VERSION, `Invalid range comparator: ${comparator}`, { range });
  }
  const [, op, majorRaw, minorRaw, patchRaw, prereleaseRaw] = partial;
  const isWild = (v) => v === undefined || v === 'x' || v === 'X' || v === '*';
  const major = Number(majorRaw);

  if (op === '' || op === '=') {
    if (parsed.major !== major) return false;
    if (isWild(minorRaw)) return true;
    if (parsed.minor !== Number(minorRaw)) return false;
    if (isWild(patchRaw)) return true;
    return compareVersions(parsed, comparator.replace(/^=/, '')) === 0;
  }

  const floor = parseVersion(
    `${major}.${isWild(minorRaw) ? 0 : minorRaw}.${isWild(patchRaw) ? 0 : patchRaw}` +
      (prereleaseRaw ? `-${prereleaseRaw}` : ''),
  );
  const cmp = compareVersions(parsed, floor);
  switch (op) {
    case '>': return cmp > 0;
    case '>=': return cmp >= 0;
    case '<': return cmp < 0;
    case '<=': return cmp <= 0;
    case '~': {
      if (cmp < 0) return false;
      // ~1 -> <2.0.0 ; ~1.2[.3] -> <1.3.0
      const ceiling = isWild(minorRaw)
        ? { major: major + 1, minor: 0, patch: 0, prerelease: [] }
        : { major, minor: Number(minorRaw) + 1, patch: 0, prerelease: [] };
      return compareVersions(parsed, ceiling) < 0;
    }
    case '^': {
      if (cmp < 0) return false;
      // ^0.0.x pins patch, ^0.x pins minor, ^x allows minor/patch drift.
      let ceiling;
      if (major > 0) ceiling = { major: major + 1, minor: 0, patch: 0, prerelease: [] };
      else if (!isWild(minorRaw) && Number(minorRaw) > 0) ceiling = { major: 0, minor: Number(minorRaw) + 1, patch: 0, prerelease: [] };
      else if (!isWild(patchRaw)) ceiling = { major: 0, minor: 0, patch: Number(patchRaw) + 1, prerelease: [] };
      else ceiling = { major: 1, minor: 0, patch: 0, prerelease: [] };
      return compareVersions(parsed, ceiling) < 0;
    }
    default:
      throw new ProtocolError(ErrorCodes.INVALID_VERSION, `Invalid range operator: ${op}`, { range });
  }
}

/**
 * Negotiate a single remote version against the local implementation.
 *
 * @param {string} remoteVersion version announced by the peer
 * @param {object} [options]
 * @param {string} [options.localVersion] defaults to PROTOCOL_VERSION
 * @param {number[]} [options.supportedMajors] majors reachable through
 *        translation, defaults to SUPPORTED_MAJORS
 * @returns {{version:string, localVersion:string, remoteVersion:string,
 *            direction:'exact'|'backward'|'forward', compatible:true}}
 * @throws {ProtocolError} INVALID_VERSION | INCOMPATIBLE_VERSION
 */
export function negotiateVersion(remoteVersion, options = {}) {
  const local = parseVersion(options.localVersion ?? PROTOCOL_VERSION);
  const remote = parseVersion(remoteVersion);
  const supportedMajors = options.supportedMajors ?? SUPPORTED_MAJORS;

  const result = (version, direction) => Object.freeze({
    version,
    localVersion: formatVersion(local),
    remoteVersion: formatVersion(remote),
    direction,
    compatible: true,
  });

  if (compareVersions(local, remote) === 0) return result(formatVersion(local), 'exact');

  const eitherPrerelease = local.prerelease.length > 0 || remote.prerelease.length > 0;
  if (!eitherPrerelease && local.major === remote.major) {
    const lower = compareVersions(local, remote) < 0 ? local : remote;
    // Remote older: we are backward compatible. Remote newer: the peer
    // must be forward compatible with us, we speak our (lower) version.
    return result(formatVersion(lower), compareVersions(remote, local) < 0 ? 'backward' : 'forward');
  }

  if (!eitherPrerelease && supportedMajors.includes(remote.major)) {
    return result(
      formatVersion(remote),
      remote.major < local.major ? 'backward' : 'forward',
    );
  }

  throw new ProtocolError(
    ErrorCodes.INCOMPATIBLE_VERSION,
    `Protocol ${formatVersion(remote)} is not compatible with ${formatVersion(local)}`,
    {
      localVersion: formatVersion(local),
      remoteVersion: formatVersion(remote),
      supportedMajors: [...supportedMajors],
    },
  );
}

/**
 * Negotiate against every version a peer offers and keep the highest
 * mutually speakable one.
 *
 * @param {string[]} remoteVersions
 * @param {object} [options] same as negotiateVersion
 * @throws {ProtocolError} INVALID_ARGUMENT (empty list),
 *         INVALID_VERSION (a malformed entry),
 *         INCOMPATIBLE_VERSION (no entry compatible)
 */
export function negotiateFromList(remoteVersions, options = {}) {
  if (!Array.isArray(remoteVersions) || remoteVersions.length === 0) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'remoteVersions must be a non-empty array', {
      received: Array.isArray(remoteVersions) ? 'empty array' : typeof remoteVersions,
    });
  }
  // Validate all entries first: a malformed version is a peer bug and
  // must not be silently skipped.
  remoteVersions.forEach((v) => parseVersion(v));

  let best = null;
  for (const candidate of remoteVersions) {
    try {
      const negotiated = negotiateVersion(candidate, options);
      if (best === null || compareVersions(negotiated.version, best.version) > 0) {
        best = negotiated;
      }
    } catch (error) {
      if (!(error instanceof ProtocolError) || error.code !== ErrorCodes.INCOMPATIBLE_VERSION) throw error;
    }
  }
  if (best === null) {
    throw new ProtocolError(ErrorCodes.INCOMPATIBLE_VERSION, 'No offered protocol version is compatible', {
      localVersion: options.localVersion ?? PROTOCOL_VERSION,
      remoteVersions: [...remoteVersions],
      supportedMajors: [...(options.supportedMajors ?? SUPPORTED_MAJORS)],
    });
  }
  return best;
}

/**
 * Full handshake negotiation: version plus capability intersection.
 * Unknown capabilities announced by the peer are ignored (forward
 * compatibility), never an error.
 *
 * @param {{version?:string, versions?:string[], capabilities?:string[]}} remote
 * @param {object} [options] negotiateVersion options plus
 * @param {string[]} [options.capabilities] locally supported capabilities
 * @returns negotiation result plus { capabilities: string[] } (sorted)
 */
export function negotiateHandshake(remote, options = {}) {
  if (remote === null || typeof remote !== 'object') {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Handshake payload must be an object');
  }
  const negotiated = Array.isArray(remote.versions)
    ? negotiateFromList(remote.versions, options)
    : negotiateVersion(remote.version, options);

  const localCaps = new Set(options.capabilities ?? []);
  const remoteCaps = Array.isArray(remote.capabilities) ? remote.capabilities : [];
  const capabilities = [...new Set(remoteCaps.filter((c) => typeof c === 'string' && localCaps.has(c)))].sort();

  return Object.freeze({ ...negotiated, capabilities: Object.freeze(capabilities) });
}
