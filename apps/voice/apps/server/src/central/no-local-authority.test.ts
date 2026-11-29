import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const retired = [
  'apps/server/src/v2t.ts',
  'apps/server/src/arbio/arbio.test.ts',
  'apps/server/src/arbio/bridge.ts',
  'apps/web/src/components/TicketsPanel.tsx',
  'apps/web/src/components/CaseReviewCard.tsx',
  'apps/web/src/components/WorkflowTraceCanvas.tsx',
  'apps/web/src/components/ticketsUi.test.ts',
  'apps/mcp-server',
  'packages/arbio-ops',
  'packages/triage',
  'packages/v2t-tickets',
  'fixtures/arbio_data'
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sources(path) : /\.(?:ts|tsx)$/.test(entry) ? [path] : [];
  });
}

describe('voice local authority removal', () => {
  it('physically removes the retired authority and console', () => {
    expect(retired.filter(path => existsSync(join(root, path)))).toEqual([]);
  });

  it('no voice source imports the retired ticket, triage or arbio-ops authority', () => {
    const offenders: string[] = [];
    for (const path of sources(join(root, 'apps')).concat(sources(join(root, 'packages')))) {
      const text = readFileSync(path, 'utf8');
      if (/@arbio-station\/(?:v2t-tickets|triage|arbio-ops)/.test(text) || /from ['"]\.\.?\/.*v2t/.test(text)) {
        offenders.push(relative(root, path).replace(/\\/g, '/'));
      }
    }
    expect(offenders).toEqual([]);
  });
});
