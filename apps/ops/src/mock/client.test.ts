import { describe, expect, it } from 'vitest';
import type { CaseWorkspace, CopilotStreamEvent, Problem, WorkspaceEvent } from '../types';
import { ROWS, FIXTURE_NOW, SOURCES, WORKSPACES } from './fixtures';
import { createMockClient } from './client';

const mk = () => createMockClient({ latencyMs: 0, now: () => FIXTURE_NOW });
const openCard = (w: CaseWorkspace) => w.approvals.find(a => a.status === 'open')!;
const LOCK = 'cas-lock-battery';

describe('mock client', () => {
  it('rejects unknown cases with 404', async () => {
    await expect(mk().getWorkspace('does-not-exist')).rejects.toMatchObject({ status: 404 });
  });

  it('approve updates the card and emits case.updated before resolving', async () => {
    const c = mk();
    const events: WorkspaceEvent[] = [];
    c.subscribe(e => events.push(e));
    const card = openCard(await c.getWorkspace(LOCK));
    let resolved = false;
    const p = c.decide(card.id, 'approve', {}, 'k1').then(() => { resolved = true; });
    const seenBeforeResolve = new Promise<boolean>(r => c.subscribe(e => { if (e.type === 'case.updated') r(!resolved); }));
    await p;
    expect(await seenBeforeResolve).toBe(true);
    expect(events.some(e => e.type === 'case.updated' && e.caseId === LOCK)).toBe(true);
    const after = (await c.getWorkspace(LOCK)).approvals.find(a => a.id === card.id)!;
    expect(after.status).toBe('approved');
    expect(after.lifecycle).toBe('executing');
    expect(after.outcome).toMatch(/^Authorized by YS · simulated receipt WO-\d+$/);
  });

  it('same idempotency key twice creates one approval event', async () => {
    const c = mk();
    const w0 = await c.getWorkspace(LOCK);
    const n = (w: CaseWorkspace) => w.timeline.filter(e => e.kind === 'approval').length;
    const id = openCard(w0).id;
    await c.decide(id, 'approve', {}, 'dup');
    await c.decide(id, 'approve', {}, 'dup');
    expect(n(await c.getWorkspace(LOCK)) - n(w0)).toBe(1);
  });

  it('failNext rejects with 503 and leaves the card open; retry with same key works', async () => {
    const c = mk();
    const id = openCard(await c.getWorkspace(LOCK)).id;
    c.failNext();
    await expect(c.decide(id, 'approve', {}, 'f1')).rejects.toMatchObject({ status: 503 } satisfies Partial<Problem>);
    expect((await c.getWorkspace(LOCK)).approvals.find(a => a.id === id)!.status).toBe('open');
    await c.decide(id, 'approve', {}, 'f1');
    expect((await c.getWorkspace(LOCK)).approvals.find(a => a.id === id)!.status).toBe('approved');
  });

  it('modify merges values into editable fields', async () => {
    const c = mk();
    const card = openCard(await c.getWorkspace(LOCK));
    const key = card.editableFields[0]!.key;
    await c.decide(card.id, 'modify', { values: { [key]: 'HausFix Berlin (€70, 2 h)' }, note: 'cheaper' }, 'm1');
    const after = (await c.getWorkspace(LOCK)).approvals.find(a => a.id === card.id)!;
    expect(after.editableFields.find(f => f.key === key)!.value).toBe('HausFix Berlin (€70, 2 h)');
    expect(after.status).toBe('approved');
  });

  it('reject re-plans', async () => {
    const c = mk();
    const id = openCard(await c.getWorkspace(LOCK)).id;
    await c.decide(id, 'reject', {}, 'r1');
    const w = await c.getWorkspace(LOCK);
    expect(w.approvals.find(a => a.id === id)!.status).toBe('rejected');
    expect(w.row.aiState).toBe('investigating');
  });

  it('takeOver pauses, supersedes cards and offers handBack; handBack reverses', async () => {
    const c = mk();
    await c.command(LOCK, 'takeOver', 't1');
    const w = await c.getWorkspace(LOCK);
    expect(w.row.aiState).toBe('paused');
    expect(w.approvals.every(a => a.status !== 'open')).toBe(true);
    expect(w.approvals.some(a => a.status === 'superseded')).toBe(true);
    expect(w.allowedCommands).toContain('handBack');
    expect(w.allowedCommands).not.toContain('takeOver');
    await c.command(LOCK, 'handBack', 't2');
    expect((await c.getWorkspace(LOCK)).row.aiState).toBe('investigating');
  });

  it('claim/release/escalate update the row', async () => {
    const c = mk();
    await c.command(LOCK, 'claim', 'c1');
    expect((await c.getWorkspace(LOCK)).row.assignee?.id).toBe('stf-ys');
    await c.command(LOCK, 'release', 'c2');
    expect((await c.getWorkspace(LOCK)).row.assignee).toBeNull();
    await c.command('cas-cleaning-conflict', 'escalate', 'c3');
    expect((await c.getWorkspace('cas-cleaning-conflict')).row.priority).toBe('P1');
  });

  it('listCases applies the query and reports view counts', async () => {
    const page = await mk().listCases({ view: 'needs_me', search: '', sort: 'priority', dir: 'asc', cursor: null, filters: { property: [], priority: [], aiState: [], assignee: [] } });
    expect(page.data.length).toBeGreaterThanOrEqual(7);
    expect(page.meta.viewCounts.needs_me).toBe(page.data.length);
    expect(page.meta.viewCounts.sla_risk).toBeGreaterThanOrEqual(3);
  });

  it('askCopilot streams steps, a draft, then done and stores the messages', async () => {
    const c = mk();
    const before = (await c.getWorkspace(LOCK)).copilot.length;
    const events: CopilotStreamEvent[] = [];
    for await (const e of c.askCopilot(LOCK, { command: 'draft_guest_reply' })) events.push(e);
    expect(events.at(-1)?.type).toBe('done');
    expect(events.filter(e => e.type === 'draft')).toHaveLength(1);
    expect(events.some(e => e.type === 'step')).toBe(true);
    expect((await c.getWorkspace(LOCK)).copilot.length).toBe(before + 2);
  });

  it('every evidence source has a source record', () => {
    for (const w of Object.values(WORKSPACES)) for (const e of w.evidence) expect(SOURCES[e.sourceId], e.sourceId).toBeDefined();
  });
});

describe('mock client robustness', () => {
  it('decide on an unknown card rejects (404) instead of throwing synchronously', async () => {
    const c = mk();
    let p: Promise<void> | undefined;
    expect(() => { p = c.decide('nope', 'approve', {}, 'x'); }).not.toThrow();
    await expect(p).rejects.toMatchObject({ status: 404 });
  });

  it('askCopilot saves the station message and emits only after done', async () => {
    const c = mk();
    let updates = 0;
    c.subscribe(e => { if (e.type === 'case.updated') updates++; });
    let atDone = -1;
    let savedAtDone = -1;
    for await (const e of c.askCopilot(LOCK, { text: 'hi' })) {
      if (e.type === 'done') { atDone = updates; savedAtDone = (await c.getWorkspace(LOCK)).copilot.filter(m => m.id === e.message.id).length; }
    }
    expect(atDone).toBe(1); // only the staff message so far
    expect(savedAtDone).toBe(0);
    expect(updates).toBe(2);
    expect((await c.getWorkspace(LOCK)).copilot.at(-1)?.role).toBe('station');
  });

  it('approving one of two cards keeps the case in needs_human', async () => {
    const c = mk();
    const w = await c.getWorkspace('cas-heating');
    await c.decide(w.approvals[0]!.id, 'approve', {}, 'a1');
    const after = await c.getWorkspace('cas-heating');
    expect(after.row.aiState).toBe('needs_human');
    expect(after.row.needsHumanReason).toBe('policy');
    expect(after.row.pendingApprovals).toBe(1);
  });
});

describe('fixtures', () => {
  it('timelines are chronological-safe: no future events, turns match their event time', () => {
    for (const [id, w] of Object.entries(WORKSPACES)) for (const e of w.timeline) {
      expect(Date.parse(e.at), `${id}/${e.id}`).toBeLessThanOrEqual(FIXTURE_NOW.getTime());
      if (e.turn) expect(e.turn.at, `${id}/${e.id}`).toBe(e.at);
    }
  });
  it('contain no door/access codes', () => {
    expect(JSON.stringify([ROWS, WORKSPACES, SOURCES])).not.toMatch(/\b(code|pin)\b[^.]{0,20}\d{4,}/i);
  });
  it('have 40 rows and 3 full workspaces sharing row identity', () => {
    expect(ROWS).toHaveLength(40);
    expect(Object.keys(WORKSPACES).sort()).toEqual(['cas-cleaning-conflict', 'cas-heating', 'cas-lock-battery']);
    for (const w of Object.values(WORKSPACES)) expect(ROWS).toContain(w.row);
  });

  it('shifts brief, timeline and evidence times by the same offset as updatedAt', async () => {
    const now = new Date(FIXTURE_NOW.getTime() + 3 * 3_600_000);
    const c = createMockClient({ latencyMs: 0, now: () => now });
    const raw = WORKSPACES[LOCK]!;
    const w = await c.getWorkspace(LOCK);
    const off = Date.parse(w.row.updatedAt) - Date.parse(raw.row.updatedAt);
    expect(off).toBe(3 * 3_600_000);
    expect(Date.parse(w.briefAt) - Date.parse(raw.briefAt)).toBe(off);
    expect(Date.parse(w.timeline[0]!.at) - Date.parse(raw.timeline[0]!.at)).toBe(off);
    expect(Date.parse(w.evidence[0]!.recordedAt) - Date.parse(raw.evidence[0]!.recordedAt)).toBe(off);
  });
});
