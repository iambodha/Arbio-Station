import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIXTURE_NOW, ROWS as ALL } from '../mock/fixtures';
import type { OperationsRow } from '../types';
import { SheetTable } from './OperationsSheet';

const ROWS = ALL as [OperationsRow, ...OperationsRow[]];
const noop = () => {};
const render = (rows = ROWS.slice(0, 3), over: Partial<Parameters<typeof SheetTable>[0]> = {}) =>
  renderToString(<SheetTable rows={rows} selectedId={null} sort="priority" dir="asc" now={FIXTURE_NOW} onOpen={noop} onSort={noop} {...over} />);

describe('SheetTable', () => {
  it('marks only the sorted column with aria-sort', () => {
    const html = render();
    expect(html.match(/aria-sort="ascending"/g)).toHaveLength(1);
    expect(render(undefined, { sort: 'dueAt', dir: 'desc' })).toContain('aria-sort="descending"');
  });
  it('renders one body row per case', () => {
    expect(render(ROWS.slice(0, 5)).match(/<tr[^>]*data-case/g)).toHaveLength(5);
  });
  it('flags the selected row', () => {
    const html = render(ROWS.slice(0, 3), { selectedId: ROWS[1]!.caseId });
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
  });
  it('shows SIMULATED for simulation rows', () => {
    expect(render()).toContain('SIMULATED');
  });
  it('renders a dash for a missing guest', () => {
    const full = ROWS.find(r => r.assignee && r.dueAt && r.waitingOn && r.guestInitials)!;
    expect(render([full])).not.toContain('—');
    expect(render([{ ...full, guestInitials: null }])).toContain('—');
  });
});
