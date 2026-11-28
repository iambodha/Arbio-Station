import type { AccessCodeView } from './types';

export type CodeChange = { lockId: string; accessPoint: string; at: string; newCode: string | null; kind: 'starts' | 'ends' | 'changes' };

/** Code starts/ends/changes within the next `withinHours`. An end followed by a start on the same lock is one 'changes'. */
export function upcomingCodeChanges(codes: AccessCodeView[], at: Date, withinHours = 24): CodeChange[] {
  const t0 = at.getTime(), t1 = t0 + withinHours * 3_600_000;
  const ahead = (iso: string) => { const t = Date.parse(iso); return t > t0 && t <= t1; };
  const out: CodeChange[] = [];
  const handled = new Set<AccessCodeView>();
  for (const c of codes) {
    if (!ahead(c.validUntil)) continue;
    // ponytail: a successor is a code on the same lock starting at the moment this one ends
    const next = codes.find(n => n !== c && n.lockId === c.lockId && Math.abs(Date.parse(n.validFrom) - Date.parse(c.validUntil)) <= 1000);
    if (next) { handled.add(next); out.push({ lockId: c.lockId, accessPoint: c.accessPoint, at: next.validFrom, newCode: next.code, kind: 'changes' }); }
    else out.push({ lockId: c.lockId, accessPoint: c.accessPoint, at: c.validUntil, newCode: null, kind: 'ends' });
  }
  for (const c of codes) if (!handled.has(c) && ahead(c.validFrom)) out.push({ lockId: c.lockId, accessPoint: c.accessPoint, at: c.validFrom, newCode: c.code, kind: 'starts' });
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
