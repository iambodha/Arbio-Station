// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import OperationsSheet from './OperationsSheet';
import { mapOperationsRow } from '../api/map';
import * as F from '../api/fixtures.test-support';
import type { WorkspaceEvent } from '../types';

const client = vi.hoisted(() => ({ listCases: vi.fn(), me: vi.fn(), subscribe: vi.fn() }));
vi.mock('../client', () => ({ getClient: () => client, MOCK_MODE: false, isProblem: () => false }));

const fresh = {
  ...mapOperationsRow(F.row, 'simulation'),
  title: 'Wi-Fi guest report',
  caseState: 'new' as const,
  aiState: 'idle' as const,
  assignee: null,
  pendingApprovals: 0,
};
const closedCase = {
  ...mapOperationsRow(F.row, 'simulation'),
  caseId: 'cas_closed001',
  title: 'Resolved boiler reset',
  caseState: 'resolved' as const,
  aiState: 'idle' as const,
  assignee: null,
  pendingApprovals: 0,
};

let onEvent: (e: WorkspaceEvent) => void;
beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  client.me.mockResolvedValue({ id: 'staff-test0001' });
  client.listCases.mockResolvedValue(F.page([]));
  client.subscribe.mockImplementation(on => { onEvent = on; return vi.fn(); });
});
afterEach(cleanup);

describe('OperationsSheet live visibility and filter popovers', () => {
  it('loads all pages, defaults to All open, shows new reports in Needs me, and fetches historical cases in Resolved', async () => {
    render(<MemoryRouter><OperationsSheet /></MemoryRouter>);
    await screen.findByText('No cases match.');
    expect(screen.getByRole('tab', { name: 'All open 0' }).getAttribute('aria-selected')).toBe('true');

    client.listCases.mockImplementation(async q => {
      if (q.view === 'resolved') return F.page([closedCase]);
      return q.cursor
        ? F.page([{ ...fresh, caseId: 'cas_second001', title: 'Station investigating', caseState: 'investigating', aiState: 'working' }])
        : F.page([fresh], 'second-page');
    });

    act(() => onEvent({ type: 'rows.changed' }));
    await screen.findByText('Wi-Fi guest report');
    expect(screen.getByText('Station investigating')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'AI managing 1' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Needs me 1' }));
    await waitFor(() => expect(screen.queryByText('Station investigating')).toBeNull());
    expect(screen.getByText('Wi-Fi guest report')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'AI managing 1' }));
    expect(screen.getByText('Station investigating')).toBeTruthy();
    expect(screen.queryByText('Wi-Fi guest report')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Resolved 0' }));
    await screen.findByText('Resolved boiler reset');
    expect(screen.getByRole('tab', { name: 'Resolved 1' }).getAttribute('aria-selected')).toBe('true');
  });

  it('closes filter popovers on mutual exclusion, outside click, and Escape', async () => {
    client.listCases.mockResolvedValue(F.page([fresh]));
    render(<MemoryRouter><OperationsSheet /></MemoryRouter>);
    await screen.findByText('Wi-Fi guest report');

    const prioritySummary = screen.getByText((_, el) => el?.tagName === 'SUMMARY' && (el.textContent?.startsWith('Priority') ?? false));
    const stateSummary = screen.getByText((_, el) => el?.tagName === 'SUMMARY' && (el.textContent?.startsWith('State') ?? false));
    const categorySummary = screen.getByText((_, el) => el?.tagName === 'SUMMARY' && (el.textContent?.startsWith('Category') ?? false));

    const priorityDetails = prioritySummary.closest('details')!;
    const stateDetails = stateSummary.closest('details')!;
    const categoryDetails = categorySummary.closest('details')!;

    expect(priorityDetails.open).toBe(false);
    fireEvent.click(prioritySummary);
    expect(priorityDetails.open).toBe(true);

    // Opening State closes Priority (mutual exclusion)
    fireEvent.click(stateSummary);
    expect(priorityDetails.open).toBe(false);
    expect(stateDetails.open).toBe(true);

    // Opening Category closes State
    fireEvent.click(categorySummary);
    expect(stateDetails.open).toBe(false);
    expect(categoryDetails.open).toBe(true);

    // Clicking outside (e.g. Pri sort header) closes Category
    fireEvent.click(screen.getByRole('button', { name: /Pri/ }));
    expect(categoryDetails.open).toBe(false);

    // Escape closes an open filter popover
    fireEvent.click(prioritySummary);
    expect(priorityDetails.open).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(priorityDetails.open).toBe(false);
  });
});
