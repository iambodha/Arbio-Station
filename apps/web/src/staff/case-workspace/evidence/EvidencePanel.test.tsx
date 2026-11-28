import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { EvidenceSource } from '../../types';
import { EvidencePanel } from './EvidencePanel';

const ev = (id: string, score: number): EvidenceSource => ({
  id, sourceId: `src-${id}`, type: 'telemetry', title: `Title ${id}`, excerpt: 'x', relevanceReason: `reason ${id}`, score, recordedAt: '2026-11-28T08:00:00+01:00',
});

describe('EvidencePanel', () => {
  const html = renderToString(<EvidencePanel evidence={[ev('E1', 0.5), ev('E2', 0.9), ev('E3', 0.7)]} />);
  it('sorts by score desc', () => {
    const order = ['ev-E2', 'ev-E3', 'ev-E1'].map((i) => html.indexOf(`id="${i}"`));
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('shows why, tag and count', () => {
    expect(html).toContain('Why: ');
    expect(html).toContain('reason E2');
    expect(html).toContain('E1 · Telemetry');
    expect(html).toContain('Evidence · ranked');
    expect(html).toContain('3 sources');
  });
});
