import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { mapWorkspace } from '../api/map';
import * as F from '../api/fixtures.test-support';
import { WORKSPACES } from '../mock/fixtures';
import type { CaseWorkspace as WS } from '../types';
import { NotFoundCase, WorkspaceView } from './CaseWorkspace';

const base = WORKSPACES['cas-lock-battery']!;
const cardId = base.approvals[0]!.id;
const render = (over: Partial<Parameters<typeof WorkspaceView>[0]> = {}, ws: WS = base) =>
  renderToString(
    <MemoryRouter>
      <WorkspaceView ws={ws} pending={new Set()} actionError={{}} onDecide={() => {}} onCommand={() => {}}
        streaming={null} onAsk={() => {}} tab="case" onTab={() => {}} {...over} />
    </MemoryRouter>,
  );

describe('WorkspaceView', () => {
  it.each([undefined, false, true])('shows approval take-over only with explicit permission %s', permission => {
    const ws = mapWorkspace({ ...F.workspace, approvals: [{ ...F.approval, canTakeOver: permission }] }, 'sandbox');
    const html = render({ onTakeOverApproval: () => {} }, ws);
    expect(html.includes('>Take over<')).toBe(permission === true);
  });
  it('renders the three labelled panels', () => {
    const html = render();
    for (const l of ['Evidence', 'Case', 'Copilot']) expect(html).toContain(`aria-label="${l}"`);
  });
  it('disables decision buttons while pending', () => {
    const html = render({ pending: new Set([cardId]) });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Approve<\/button>/);
    expect(html).toContain('Sending… waiting for Station');
  });
  it('shows an inline error for a failed decision', () => {
    const html = render({ actionError: { [cardId]: 'Simulated provider outage' } });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Simulated provider outage');
  });
  it('shows a failed command in the header', () => {
    const html = render({ actionError: { 'cmd:claim': 'Command failed' } });
    expect(html).toMatch(/role="alert"[^>]*>Command failed/);
  });
  it('shows outcome and no Approve button for a decided card', () => {
    const ws: WS = { ...base, approvals: base.approvals.map(c => ({ ...c, status: 'approved', outcome: 'Dispatched at 09:31' })) };
    const html = render({}, ws);
    expect(html).toContain('Dispatched at 09:31');
    expect(html).not.toContain('>Approve<');
  });
});

describe('NotFoundCase', () => {
  it('says so', () => {
    expect(renderToString(<MemoryRouter><NotFoundCase /></MemoryRouter>)).toContain('Case not found');
  });
});

describe('WorkspaceView with real panels', () => {
  it('renders evidence cards and a citation button for cas-heating', () => {
    const html = render({}, WORKSPACES['cas-heating']!);
    expect(html).toContain('id="ev-E1"');
    expect(html).toMatch(/<button[^>]*>E1<\/button>/);
  });

  it('renders Historical context, Internal note box, and state-appropriate lifecycle buttons', () => {
    const withHistory: WS = {
      ...base,
      historicalResolutions: [{
        sourceId: 'src-case-0877',
        resolutionId: 'res-0877',
        category: 'access',
        objectLabel: 'Smart lock',
        symptom: 'Low battery',
        summary: 'Swapped AA lithium pack before arrival.',
        attemptedActions: ['Dispatch technician'],
        outcome: 'resolved',
        verified: true,
        occurredAt: '2026-11-07T22:40:00+01:00',
        timeToResolveMinutes: 40,
        cost: '€85.00',
        score: 0.91,
        relevanceReason: 'Same lock model',
      }],
    };
    const openHtml = render({ onAddNote: () => {} }, withHistory);
    expect(openHtml).toContain('Similar past resolutions');
    expect(openHtml).toContain('Swapped AA lithium pack before arrival.');
    expect(openHtml).toContain('aria-label="Internal note"');
    expect(openHtml).toContain('>Confirm fix<');
    expect(openHtml).toContain('>Cancel case<');
    expect(openHtml).not.toContain('>Reopen case<');

    const resolvedWs: WS = { ...base, allowedCommands: [], row: { ...base.row, caseState: 'resolved', aiState: 'done' } };
    const resolvedHtml = render({}, resolvedWs);
    expect(resolvedHtml).toContain('>Reopen case<');
    expect(resolvedHtml).not.toContain('>Confirm fix<');
  });
});
