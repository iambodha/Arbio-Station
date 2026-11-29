import type { MockStaffWorkspaceClient as StaffWorkspaceClient } from './types';
import { applyQuery, viewCounts } from '../operations/query';
import type {
  ApprovalCard, CaseCommand, CaseWorkspace, CopilotCommand, CopilotMessage, CopilotStreamEvent, Decision, OperationsRow,
  Problem, TimelineEvent, WorkspaceEvent,
} from './types';
import { CANNED_REPLIES, FIXTURE_NOW, ME, ROWS, SOURCES, WORKSPACES, commandsFor, minimalWorkspace } from './fixtures';
import type { CannedReply } from './fixtures';

const problem = (status: number, title: string): Problem => ({ type: 'about:blank', title, status });
const sleep = (ms: number) => (ms > 0 ? new Promise<void>(r => setTimeout(r, ms)) : Promise.resolve());
const COMMAND_LABEL: Record<CopilotCommand, string> = {
  investigate: 'Investigate', compare_options: 'Compare options', draft_guest_reply: 'Draft guest reply',
  retry_vendor: 'Retry vendor', schedule_followup: 'Schedule follow-up', escalate: 'Escalate',
};

export function createMockClient(opts: { latencyMs?: number; now?: () => Date; failNext?: boolean } = {}): StaffWorkspaceClient & { failNext(): void } {
  const latency = opts.latencyMs ?? 600;
  const now = opts.now ?? (() => new Date());
  const offset = now().getTime() - FIXTURE_NOW.getTime(); // keeps fixture SLAs live relative to real time
  const shift = (iso: string) => new Date(Date.parse(iso) + offset).toISOString();

  // One structuredClone keeps row identity between ROWS and WORKSPACES[*].row.
  const { rows, workspaces } = structuredClone({ rows: ROWS, workspaces: WORKSPACES });
  const rowsById = new Map(rows.map(r => [r.caseId, r]));
  for (const r of rows) { r.updatedAt = shift(r.updatedAt); if (r.dueAt) r.dueAt = shift(r.dueAt); }
  for (const w of Object.values(workspaces)) {
    for (const c of w.approvals) if (c.expiresAt) c.expiresAt = shift(c.expiresAt);
    w.briefAt = shift(w.briefAt);
    for (const s of w.plan) if (s.at) s.at = shift(s.at);
    for (const e of w.timeline) { e.at = shift(e.at); if (e.turn) e.turn.at = shift(e.turn.at); }
    for (const m of w.copilot) m.at = shift(m.at);
    for (const e of w.evidence) e.recordedAt = shift(e.recordedAt);
  } // editableFields datetimes stay as written

  const prevAssignee = new Map<string, OperationsRow['assignee']>();
  const listeners = new Set<(e: WorkspaceEvent) => void>();
  const seen = new Map<string, Promise<void>>();
  let failFlag = opts.failNext ?? false;
  let receipt = 55120;
  let uid = 0;
  const nextId = (p: string) => `${p}-${++uid}`;

  const wsFor = (caseId: string): CaseWorkspace => {
    const r = rowsById.get(caseId);
    if (!r) throw problem(404, 'Case not found');
    return (workspaces[caseId] ??= minimalWorkspace(r, now()));
  };
  const emit = (caseId: string) => {
    for (const l of [...listeners]) { l({ type: 'case.updated', caseId }); l({ type: 'rows.changed' }); }
  };
  const iso = () => now().toISOString();
  const log = (w: CaseWorkspace, kind: TimelineEvent['kind'], tone: TimelineEvent['tone'], label: string, actor: string, detail: string | null = null) =>
    w.timeline.push({ id: nextId('tl'), at: iso(), kind, tone, label, actor, detail, turn: null });
  const sys = (w: CaseWorkspace, text: string) =>
    w.copilot.push({ id: nextId('cp'), role: 'system', text, steps: [], draft: null, at: iso() });
  const touch = (w: CaseWorkspace) => { w.row.updatedAt = iso(); w.allowedCommands = commandsFor(w.row); };

  /** Wait, mutate, emit, resolve. A repeated idempotency key resolves like the first call; failures are retryable. */
  function mutate(idem: string, caseId: string, fn: (w: CaseWorkspace) => void): Promise<void> {
    const prior = seen.get(idem);
    if (prior) return prior;
    const fail = failFlag;
    failFlag = false;
    const p = (async () => {
      await sleep(latency);
      if (fail) throw problem(503, 'Simulated provider outage');
      const w = wsFor(caseId);
      fn(w);
      touch(w);
      emit(caseId);
    })();
    seen.set(idem, p);
    p.catch(() => seen.delete(idem));
    return p;
  }

  const findCard = (cardId: string): { card: ApprovalCard; w: CaseWorkspace } => {
    for (const w of Object.values(workspaces)) { const card = w.approvals.find(a => a.id === cardId); if (card) return { card, w }; }
    throw problem(404, 'Approval not found');
  };
  const closeCard = (w: CaseWorkspace) => {
    w.row.pendingApprovals = Math.max(0, w.row.pendingApprovals - 1);
    if (w.row.pendingApprovals === 0) w.row.needsHumanReason = null;
  };

  async function decide(cardId: string, d: Decision, body: { values?: Record<string, string>; note?: string }, idem: string) {
    return mutate(idem, findCard(cardId).card.caseId, () => {
      const { card, w } = findCard(cardId);
      if (card.status !== 'open' || !card.allowedDecisions.includes(d)) throw problem(409, 'Decision not allowed');
      closeCard(w);
      if (d === 'reject') {
        card.status = 'rejected';
        card.outcome = `Rejected by ${ME.initials} · Station is re-planning`;
        log(w, 'approval', 'warn', `Action rejected: ${card.title}`, `${ME.initials} · owner`, body.note ?? null);
        sys(w, 'You rejected · Station is re-planning');
        if (w.row.pendingApprovals === 0) { w.row.aiState = 'investigating'; w.row.caseState = 'investigating'; }
        return;
      }
      if (d === 'modify') for (const f of card.editableFields) if (body.values && f.key in body.values) f.value = body.values[f.key] ?? f.value;
      card.status = 'approved'; card.lifecycle = 'executing';
      card.outcome = `Authorized by ${ME.initials} · simulated receipt WO-${receipt++}`;
      log(w, 'approval', 'ok', `${d === 'modify' ? 'Action modified and authorized' : 'Action authorized'}: ${card.title}`, `${ME.initials} · owner`, body.note ?? null);
      log(w, 'receipt', 'neutral', 'Execution started', 'Station', `${card.outcome} · action proposed → authorized → executing`);
      const cur = w.plan.findIndex(s => s.status === 'current');
      if (cur >= 0) { w.plan[cur]!.status = 'done'; w.plan[cur]!.at = iso(); w.plan[cur]!.note = null; const nx = w.plan[cur + 1]; if (nx) nx.status = 'current'; }
      sys(w, 'You approved · Station is executing');
      if (w.row.pendingApprovals === 0) { w.row.aiState = 'acting'; w.row.caseState = 'executing'; w.row.nextAction = 'Executing approved action'; }
    });
  }

  function command(caseId: string, cmd: CaseCommand, idem: string, body?: import('../types').CaseCommandBody) {
    return mutate(idem, caseId, w => {
      const r = w.row;
      if (cmd === 'confirmFix') {
        r.caseState = 'resolved'; r.aiState = 'done'; r.nextAction = 'Closed'; r.waitingOn = null;
        log(w, 'receipt', 'ok', 'Fix confirmed', ME.initials, body?.summary ?? null);
        return;
      }
      if (cmd === 'cancel') {
        r.caseState = 'cancelled'; r.aiState = 'done'; r.nextAction = 'Cancelled'; r.waitingOn = null;
        log(w, 'state', 'warn', `Cancelled (${body?.reason ?? 'other'})`, ME.initials, body?.note ?? null);
        return;
      }
      if (cmd === 'reopen') {
        r.caseState = 'investigating'; r.aiState = 'investigating'; r.nextAction = 'Re-investigating';
        log(w, 'state', 'neutral', 'Reopened', ME.initials, body?.reason ?? null);
        return;
      }
      if (!w.allowedCommands.includes(cmd)) throw problem(409, 'Command not allowed');
      switch (cmd) {
        case 'claim': r.assignee = ME; log(w, 'note', 'neutral', `Claimed by ${ME.initials}`, ME.initials); break;
        case 'release': r.assignee = null; log(w, 'note', 'neutral', `Released by ${ME.initials}`, ME.initials); break;
        case 'escalate': r.priority = 'P1'; log(w, 'note', 'warn', `Escalated by ${ME.initials} to the lead`, ME.initials); break;
        case 'takeOver':
          prevAssignee.set(caseId, r.assignee);
          r.assignee = ME; r.aiState = 'paused'; r.caseState = 'executing'; r.pendingApprovals = 0;
          for (const c of w.approvals) if (c.status === 'open') c.status = 'superseded';
          log(w, 'note', 'neutral', `Taken over by ${ME.initials} · Station paused`, ME.initials);
          sys(w, "You're in control · Station is paused on this case");
          break;
        case 'handBack':
          r.aiState = 'investigating'; r.caseState = 'investigating'; r.assignee = prevAssignee.get(caseId) ?? null;
          log(w, 'note', 'ai', `Handed back to Station by ${ME.initials}`, ME.initials);
          sys(w, 'You handed back · Station is investigating again');
          break;
      }
    });
  }

  function reply(w: CaseWorkspace, input: { text: string } | { command: CopilotCommand }): CannedReply {
    if ('command' in input) {
      const canned = CANNED_REPLIES[w.row.caseId]?.[input.command];
      if (canned) return canned;
      const draft = input.command === 'draft_guest_reply' ? 'Hello, a quick update on your stay: we are on it and will message you as soon as there is news.' : undefined;
      return { steps: ['Searched history'], text: draft ? 'Draft, not sent:' : `${COMMAND_LABEL[input.command]}: nothing new to add yet.`, draft };
    }
    const ids = w.evidence.slice(0, 2).map(e => `[${e.id}]`);
    return { steps: ['Searched history', 'Checked vendor and policy'], text: ids.length ? `Nothing new beyond ${ids.join(' and ')}. The recommendation stands.` : 'Nothing new on this case yet.' };
  }

  async function* askCopilot(caseId: string, input: { text: string } | { command: CopilotCommand }): AsyncGenerator<CopilotStreamEvent> {
    const w = wsFor(caseId);
    const msgBase = (role: CopilotMessage['role'], text: string): CopilotMessage => ({ id: nextId('cp'), role, text, steps: [], draft: null, at: iso() });
    w.copilot.push(msgBase('staff', 'text' in input ? input.text : COMMAND_LABEL[input.command]));
    emit(caseId);
    const r = reply(w, input);
    const stepMs = latency > 0 ? 400 : 0;
    for (const [i, label] of r.steps.entries()) {
      if (i > 0) await sleep(stepMs);
      yield { type: 'step', step: { label, status: 'running' } };
      await sleep(stepMs);
      yield { type: 'step', step: { label, status: 'done' } };
    }
    yield { type: 'text', text: r.text };
    if (r.draft) yield { type: 'draft', draft: r.draft };
    const message: CopilotMessage = { ...msgBase('station', r.text), steps: r.steps.map(label => ({ label, status: 'done' as const })), draft: r.draft ?? null };
    yield { type: 'done', message };
    // Persist only after `done` was delivered, so the message never shows both as streaming and as saved.
    w.copilot.push(message);
    touch(w);
    emit(caseId);
  }

  return {
    failNext() { failFlag = true; },
    me: async () => ME,
    async listCases(q) {
      await sleep(Math.min(latency, 150));
      const data = applyQuery(rows, q, ME.id, now());
      return structuredClone({ data, meta: { nextCursor: null, total: data.length, viewCounts: viewCounts(rows, q, ME.id, now()) } });
    },
    async getWorkspace(caseId) { await sleep(Math.min(latency, 150)); return structuredClone(wsFor(caseId)); },
    async getSource(sourceId) {
      const s = SOURCES[sourceId];
      if (!s) throw problem(404, 'Source not found');
      return { ...structuredClone(s), recordedAt: shift(s.recordedAt) };
    },
    decide,
    command,
    addNote: (caseId, text, idem) => mutate(idem, caseId, w => log(w, 'note', 'neutral', 'Internal note', ME.initials, text.trim())),
    sendGuestReply: (caseId, body, idem) => mutate(idem, caseId, w => log(w, 'tool', 'ok', 'comms.send_guest_message', ME.initials, body.text.trim())),
    askCopilot,
    sendFeedback: (caseId, f, idem) => mutate(idem, caseId, w => log(w, 'note', 'neutral', `Correction sent: ${f.kind.replaceAll('_', ' ')}`, ME.initials, f.shouldHave)),
    subscribe(on, onLive) {
      listeners.add(on);
      onLive?.('live');
      return () => { listeners.delete(on); };
    },
  };
}
