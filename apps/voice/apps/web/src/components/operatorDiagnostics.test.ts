import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionSnapshot } from '@arbio-station/voice-contracts';
import { OperatorDiagnostics } from './OperatorDiagnostics';

const snapshot: SessionSnapshot = {
  id: 'session-fixture',
  unitId: 'unit-fixture',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'active',
  mode: 'ai',
  modeEpoch: 0,
  version: 1,
  language: 'en',
  humanLanguage: 'de',
  transport: 'local',
  participants: [],
  transcript: [],
  cards: [],
  gaps: [],
  providers: [],
  demo: true
};

describe('operator diagnostics honesty', () => {
  it('does not present browser-local untagged loss accounting as session telemetry', () => {
    const html = renderToStaticMarkup(createElement(OperatorDiagnostics, {
      snapshot,
      connection: 'connected',
      reconnectAttempt: 0,
      peerState: 'inactive'
    }));

    expect(html).not.toContain('Untagged output losses');
    expect(html).not.toContain('generated audio had no item ID');
  });
});
