export { QuantumSearchAdapter, createSearchAdapter } from './adapter.js';
export {
  ADAPTER_VERSION,
  SUPPORTED_HOST_MAJORS,
  CAPABILITIES,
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
  findPaymentSecret,
} from './policy.js';
