import type { TicketRow } from '@arbio-station/api-client';
import { label } from '../i18n/format';
import type { T } from '../i18n/i18n';

const cell = (v: string | number | null | undefined): string => {
  const s = v == null ? '' : String(v);
  // Quote everything; neutralise spreadsheet formulas (=, +, -, @ at the start).
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
};

/** The rows as a CSV file the browser downloads (Excel opens it; UTF-8 with BOM). */
export function downloadCsv(t: T, rows: readonly TicketRow[], names: ReadonlyMap<string, string>): void {
  const head = ['Number', 'Title', 'Type', 'Priority', 'Status', 'Team', 'Assignee', 'Unit', 'Guest', 'Channel', 'Created', 'Due', 'Updated', 'Ticket id'];
  const lines = rows.map((r) =>
    [
      r.number ? `C-${r.number}` : '',
      r.title,
      label(t, 'category', r.category),
      label(t, 'priority', r.priority),
      label(t, 'status', r.status),
      r.owningTeam ? label(t, 'team', r.owningTeam) : '',
      r.assignee ? (names.get(r.assignee.staffId) ?? r.assignee.name) : '',
      r.unitName,
      r.guestName,
      label(t, 'channel', r.channel),
      r.createdAt,
      r.dueAt,
      r.updatedAt,
      r.ticketId,
    ]
      .map(cell)
      .join(','),
  );
  const csv = `﻿${[head.map(cell).join(','), ...lines].join('\r\n')}`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `arbio-tickets-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
