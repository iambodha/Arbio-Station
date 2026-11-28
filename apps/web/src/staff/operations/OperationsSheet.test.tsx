import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIXTURE_NOW, ROWS as ALL } from '../mock/fixtures';
import { DEFAULT_QUERY } from './query';
import type { OperationsRow, Page } from '../types';
import { SheetTable, loadAllPages } from './OperationsSheet';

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
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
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

describe('loadAllPages', () => {
  it('follows nextCursor, concatenates rows and keeps first-page meta', async () => {
    const counts = ROWS[0] && { needs_me: 1, ai_managing: 0, waiting: 0, sla_risk: 0, all: 3 };
    const pages: Page<OperationsRow>[] = [
      { data: [ROWS[0], ROWS[1]!], meta: { nextCursor: 'c2', total: 3, viewCounts: counts } },
      { data: [ROWS[2]!], meta: { nextCursor: null, total: 99, viewCounts: { ...counts, all: 99 } } },
    ];
    const seen: (string | null)[] = [];
    const out = await loadAllPages(async q => { seen.push(q.cursor); return pages[seen.length - 1]!; }, DEFAULT_QUERY);
    expect(seen).toEqual([null, 'c2']);
    expect(out.data.map(r => r.caseId)).toEqual([ROWS[0].caseId, ROWS[1]!.caseId, ROWS[2]!.caseId]);
    expect(out.meta.total).toBe(3);
  });
});
