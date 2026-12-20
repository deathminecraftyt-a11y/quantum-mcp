export { QuantumSearchAdapter, createSearchAdapter } from './adapter.js';
export {
  ADAPTER_VERSION,
  SUPPORTED_HOST_MAJORS,
  CAPABILITIES,
  CORE_CAPABILITIES,
  EXTENDED_CAPABILITIES,
  detectCapabilities,
  resolveCapability,
} from './detect.js';
export {
  SearchAdapterError,
  CapabilityUnavailableError,
  PolicyBlockedError,
  ApprovalError,
  ValidationError,
} from './errors.js';
export {
  isPrivateTab,
  isPaymentUrl,
  publicTab,
  redactUrl,
  scrubText,
  scrubValue,
  assertNavigableUrl,
  assertTypeTargetAllowed,
  isPrivateHost,
  findPaymentSecret,
} from './policy.js';
export {
  sensitiveCategory, isSensitiveUrl, assertNotSensitiveUrl, assertNotCookieCaptcha,
} from './policy.js';
export { LiveSession, LIVE_STATES, LIVE_EVENT_TYPES } from './live-session.js';
export {
  PairingRegistry, PAIRING_PROTOCOL, generatePairingCode, normalizePairingCode,
  pairingQrPayload, parsePairingQr, hashSecret,
} from './pairing.js';
