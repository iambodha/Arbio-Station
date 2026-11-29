import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CopilotMessage } from '../../types';
import { COMMAND_LABELS, CopilotPanel } from './CopilotPanel';

const msg = (o: Partial<CopilotMessage>): CopilotMessage => ({ id: 'm', role: 'station', text: '', steps: [], draft: null, at: '2026-11-28T10:00:00Z', ...o });
const base = { caseId: 'c1', messages: [] as CopilotMessage[], streaming: null, paused: false, evidenceIds: new Set(['E1']), onAsk: () => undefined };
const html = (p: Partial<Parameters<typeof CopilotPanel>[0]> = {}) => renderToString(<CopilotPanel {...base} {...p} />);

describe('CopilotPanel', () => {
  it('renders all six command chips', () => {
    const h = html();
    for (const l of Object.values(COMMAND_LABELS)) expect(h).toContain(l);
    expect(Object.keys(COMMAND_LABELS)).toHaveLength(6);
  });
  it('offers assist resume only when paused and permitted', () => {
    expect(html()).not.toContain('Resume in assist mode');
    expect(html({ paused: true })).not.toContain('Resume in assist mode');
    expect(html({ paused: true, onHandBack: () => undefined })).toContain('Resume in assist mode');
  });
  it('renders tool step labels', () => {
    expect(html({ messages: [msg({ steps: [{ label: 'Searched history', status: 'done' }] })] })).toContain('Searched history');
  });
  it('renders draft with a Send to guest button', () => {
    expect(html({ messages: [msg({ draft: 'Ciao!' })] })).toContain('Send to guest');
  });
  it('disables Send while streaming', () => {
    const h = html({ streaming: msg({ id: 'streaming' }) });
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*>Send<\/button>|<button[^>]*>Send<\/button>/);
    expect(/<button[^>]*disabled[^>]*type="submit"[^>]*>Send<|<button[^>]*type="submit"[^>]*disabled[^>]*>Send</.test(h)).toBe(true);
  });
  it('renders a copilot error as an alert', () => {
    expect(html({ error: 'Copilot unavailable' })).toMatch(/role="alert"[^>]*>Copilot unavailable/);
    expect(html()).not.toContain('role="alert"');
  });
});
