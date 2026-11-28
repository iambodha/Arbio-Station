import { Document } from 'yaml';
import { buildOpenApiDocument } from '../src/index.js';

export const OPENAPI_HEADER = [
  ' GENERATED FILE - do not edit by hand.',
  ' Source: packages/contracts/src (Zod schemas + api/operations.ts).',
  ' Regenerate: pnpm --filter @arbio-station/contracts gen:openapi',
].join('\n');

/** Deterministic YAML rendering of the OpenAPI document (no anchors/aliases, LF newlines). */
export const renderOpenApiYaml = (): string => {
  const doc = new Document(buildOpenApiDocument(), { aliasDuplicateObjects: false });
  doc.commentBefore = OPENAPI_HEADER;
  return doc.toString({ lineWidth: 100, minContentWidth: 40, blockQuote: 'literal' });
};
