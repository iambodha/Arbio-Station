/**
 * Public interface of the data pack importer (D-002). See importer.ts for the flow and
 * secrets.ts / scrub.ts for SEC-005 secret vaulting.
 */
export { tenantIdFromOrganisationId } from './ids.js';
export {
  type ImportOptions,
  type ImportReport,
  importArbioPack,
  PACK_FILE_NAMES,
  PackPathError,
  packFilePath,
  resolvePackFile,
} from './importer.js';
export type { ArbioPack } from './pack-types.js';
export {
  candidateTokens,
  createSecretScrubber,
  type RuntimeScrubResult,
  type RuntimeScrubScope,
  type SecretScrubber,
} from './runtime-secrets.js';
export { detectSecretsInText, SecretDictionary } from './scrub.js';
export type { TableReport } from './write.js';
