/**
 * Writes docs/api/openapi.yaml from the Zod contracts. Run:
 *   pnpm --filter @arbio-station/contracts gen:openapi
 * test/openapi.test.ts fails when the committed file differs from this output.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderOpenApiYaml } from './render.js';

const target = fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url));
writeFileSync(target, renderOpenApiYaml(), 'utf8');
console.log(`wrote ${target}`);
