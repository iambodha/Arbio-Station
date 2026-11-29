import * as C from '@arbio-station/contracts';
import type { z } from 'zod';
import type { StaffWorkspaceClient } from '../client';
import type * as U from '../types';
import { Http, problem, type ApiOptions } from './http';
import { mapCopilotTurn, mapFeedbackRequest, mapHistoricalResolution, mapMe, mapOperationsRow, mapSourceRecord, mapWorkspace } from './map';
import { toOperationsParams } from './query';
import { stream } from './sse';

function timelineEventRank(item: C.TimelineItem): number {
  const eventType = item.refs.eventType ?? item.title;
  if (eventType === 'case.opened' || eventType === 'case.created') return 10;
  if (eventType === 'problem.opened' || eventType.startsWith('problem.') || item.kind === 'link') return 20;
  if (item.refs.turnId !== null || item.kind === 'message') return 30;
  if (item.kind === 'state_change') return 40;
  if (item.kind === 'plan') return 50;
  if (item.kind === 'action') return 60;
  if (item.kind === 'approval') return 70;
  if (item.kind === 'receipt') return 80;
  if (item.kind === 'verification') return 90;
  return 100;
}

export function compareTimelineItems(a: C.TimelineItem, b: C.TimelineItem): number {
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
  if ((Number.isNaN(ta) || Number.isNaN(tb)) && a.at !== b.at) return a.at.localeCompare(b.at);
  const rankDiff = timelineEventRank(a) - timelineEventRank(b);
  if (rankDiff !== 0) return rankDiff;
  return a.id.localeCompare(b.id);
}

const COMMS_CHANNELS = ['sms', 'whatsapp', 'email', 'ota_message'] as const;
type CommsChannel = (typeof COMMS_CHANNELS)[number];
const isCommsChannel = (c: string | null | undefined): c is CommsChannel =>
  !!c && (COMMS_CHANNELS as readonly string[]).includes(c);

export function createApiClient(options: ApiOptions = {}): StaffWorkspaceClient {
  const http = new Http(options);
  const etags = new Map<string, string>();
  const caseSnapshots = new Map<string, C.CaseWorkspace>();
  const approvals = new Map<string, C.ApprovalCard>();
  const listeners = new Set<{ on: (e: U.WorkspaceEvent) => void; live?: (s: U.LiveState) => void; error?: (p: U.Problem) => void }>();
  const active = new Set<AbortController>();
  const finalMessages = new Map<string, U.CopilotMessage>();
  const finalCases = new Map<string, string>();
  const runResults = new Map<string, U.CopilotMessage[]>();
  const openCases = new Set<string>();
  const workspaceSeq = new Map<string, number>();
  let session: z.infer<typeof C.MeSchema> | undefined;
  let sessionRequest: Promise<U.Actor> | undefined;
  let subscription: AbortController | undefined;
  let health: U.LiveState = 'reconnecting';
  const queued = new Map<string, U.WorkspaceEvent>();
  let flushQueued = false;
  const emit = (e: U.WorkspaceEvent) => {
    queued.set(e.type === 'case.updated' ? e.caseId : 'rows', e);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => { flushQueued = false; const events = [...queued.values()]; queued.clear(); for (const event of events) listeners.forEach(l => l.on(event)); });
  };
  const live = (s: U.LiveState) => { health = s; listeners.forEach(l => l.live?.(s)); };
  async function me() {
    const { data } = await http.request('getMe', C.MeSchema);
    if (session && (session.tenant.id !== data.tenant.id || JSON.stringify(session.actor) !== JSON.stringify(data.actor))) dispose();
    session = data;
    return mapMe(data);
  }
  async function mode() {
    if (!session) await (sessionRequest ??= me().finally(() => { sessionRequest = undefined; }));
    return session!.runtime.mode;
  }
  function dispose() {
    http.reset(); queued.clear(); health = 'reconnecting';
    subscription?.abort(); subscription = undefined;
    active.forEach(c => c.abort()); active.clear(); listeners.clear(); etags.clear(); caseSnapshots.clear(); approvals.clear(); finalMessages.clear(); finalCases.clear(); runResults.clear(); openCases.clear(); workspaceSeq.clear(); session = undefined;
  }
  async function all<T extends z.ZodType>(id: string, schema: T, params: Record<string, string>, initial?: z.infer<T>): Promise<z.infer<T>> {
    const page = initial ?? (await http.request(id, schema, { params })).data;
    // Schemas passed here are exclusively canonical page schemas; preserve their item type at the boundary.
    const result = page as { data: unknown[]; meta: { nextCursor: string | null } };
    const seen = new Set<string>();
    while (result.meta.nextCursor) {
      const cursor = result.meta.nextCursor;
      if (seen.has(cursor) || seen.size >= 100) throw problem(502, 'Invalid or excessive pagination');
      seen.add(cursor);
      const next = (await http.request(id, schema, { params, query: new URLSearchParams({ cursor }) })).data as typeof result;
      result.data.push(...next.data); result.meta = next.meta;
    }
    return page;
  }
  const client: StaffWorkspaceClient = {
    me, dispose,
    async listCases(q) {
      const runtime = await mode();
      const { data } = await http.request('listCases', C.OperationsRowPageSchema, { query: toOperationsParams(q) });
      return { data: data.data.map(r => mapOperationsRow(r, runtime)), meta: data.meta };
    },
    async getWorkspace(caseId) {
      const runtime = await mode();
      const params = { caseId };
      openCases.add(caseId);
      const seq = (workspaceSeq.get(caseId) ?? 0) + 1; workspaceSeq.set(caseId, seq);
      const { data: ws, etag } = await http.request('getCaseWorkspace', C.CaseWorkspaceSchema, { params });
      if (workspaceSeq.get(caseId) === seq) {
        caseSnapshots.set(caseId, ws);
        if (etag) etags.set(caseId, etag);
        else if (ws.case.version) etags.set(caseId, `"${ws.case.version}"`);
        else etags.delete(caseId);
      }
      const historyQuery = new URLSearchParams({ category: ws.case.category });
      if (C.CaseIdSchema.safeParse(caseId).success) historyQuery.set('similarToCaseId', caseId);
      if (ws.case.scope.propertyId) historyQuery.set('propertyId', ws.case.scope.propertyId);
      const [evidence, timeline, messages, historicalResolutions] = await Promise.all([
        ws.evidence.data.length === 0 && !ws.evidence.meta.nextCursor
          ? all('listCaseEvidence', C.EvidenceItemPageSchema, params).catch(() => ws.evidence)
          : all('listCaseEvidence', C.EvidenceItemPageSchema, params, ws.evidence),
        all('listCaseTimeline', C.TimelineItemPageSchema, params, ws.timeline),
        all('listCopilotMessages', C.ConversationTurnPageSchema, params),
        http.request('searchHistoricalResolutions', C.HistoricalResolutionHitPageSchema, { query: historyQuery })
          .then(r => r.data.data.map(mapHistoricalResolution), () => []),
      ]);
      ws.evidence = { ...evidence, data: [...new Map(evidence.data.map(e => [e.evidenceId, e])).values()] };
      ws.timeline = { ...timeline, data: [...new Map(timeline.data.map(e => [e.id, e])).values()].sort(compareTimelineItems) };
      if (workspaceSeq.get(caseId) === seq) ws.approvals.forEach(a => approvals.set(a.approvalId, a));
      const mapped = mapWorkspace(ws, runtime, [...new Map(messages.data.map(t => [t.id, t])).values()]);
      if (historicalResolutions.length > 0) mapped.historicalResolutions = historicalResolutions;
      mapped.copilot = mapped.copilot.map(m => finalMessages.get(m.id) ?? m);
      for (const m of finalMessages.values()) if (finalCases.get(m.id) === caseId && !mapped.copilot.some(t => t.id === m.id)) mapped.copilot.push(m);
      mapped.copilot.push(...(runResults.get(caseId) ?? []));
      return mapped;
    },
    async getSource(sourceId) {
      return mapSourceRecord((await http.request('getSource', C.EvidenceSourceSchema, { params: { sourceId } })).data);
    },
    async decide(approvalId, decision, body, key) {
      let payload: unknown;
      if (decision === 'modify') {
        const approval = approvals.get(approvalId);
        if (!approval) throw problem(412, 'Refresh the approval before editing');
        const input = { ...approval.action.input };
        for (const [field, value] of Object.entries(body.values ?? {})) {
          const descriptor = approval.editableFields?.find(f => f.key === field);
          if (!descriptor || !['text', 'select'].includes(descriptor.kind) || typeof input[field] !== 'string' || (descriptor.options && !descriptor.options.includes(value))) throw problem(422, 'This tool field requires a typed editor');
          input[field] = value;
        }
        payload = { input: body.input ?? input, note: body.note };
      } else payload = decision === 'reject' ? { reason: body.note } : { ...(body.note ? { note: body.note } : {}) };
      const id = ({ approve: 'approveApproval', modify: 'modifyApproval', reject: 'rejectApproval' } as const)[decision];
      const { data } = await http.request(id, C.ApprovalDecisionResultSchema, { params: { approvalId }, key, body: payload });
      emit({ type: 'case.updated', caseId: data.approval.caseId }); emit({ type: 'rows.changed' });
    },
    async takeOverApproval(approvalId, key) {
      const { data } = await http.request('takeOverApproval', C.ApprovalDecisionResultSchema, { params: { approvalId }, key, body: {} });
      emit({ type: 'case.updated', caseId: data.approval.caseId }); emit({ type: 'rows.changed' });
    },
    async addNote(caseId, text, key) {
      try {
        const { etag } = await http.request('addCaseNote', C.CaseNoteSchema, {
          params: { caseId }, key, body: { text: text.trim() }, etag: etags.get(caseId),
        });
        if (etag) etags.set(caseId, etag);
      } catch (e) {
        if ((e as U.Problem).status === 412 || (e as U.Problem).status === 409) { etags.delete(caseId); emit({ type: 'case.updated', caseId }); }
        throw e;
      }
      emit({ type: 'case.updated', caseId }); emit({ type: 'rows.changed' });
    },
    async sendGuestReply(caseId, body, key) {
      const snap = caseSnapshots.get(caseId);
      const reservationId = snap?.stay?.reservation.id ?? snap?.case.scope.reservationIds[0] ?? snap?.operationsRow?.guest?.reservationId ?? 'rsv_unknown';
      const conv = snap?.conversations.find(c => isCommsChannel(c.channel));
      const channel: CommsChannel = body.channel ?? (conv && isCommsChannel(conv.channel) ? conv.channel : 'email');
      const problemId = snap?.case.primaryProblemId;
      const actionPayload = {
        caseId,
        ...(problemId && C.ProblemIdSchema.safeParse(problemId).success ? { problemId } : {}),
        toolId: 'comms.send_guest_message',
        input: {
          reservationId,
          channel,
          text: body.text.trim(),
          ...(conv ? { conversationId: conv.id } : {}),
        },
        rationale: body.rationale ?? 'Staff sent Copilot guest reply draft',
      };
      const headers = new Headers({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      });
      const currentEtag = etags.get(caseId);
      if (currentEtag) headers.set('If-Match', currentEtag);
      let handledByCaseEndpoint = false;
      try {
        const res = await http.fetcher(`${http.base}/v1/cases/${encodeURIComponent(caseId)}/actions`, {
          method: 'POST', credentials: 'include', headers, body: JSON.stringify(actionPayload),
        });
        if (res.ok) {
          const nextEtag = res.headers.get('ETag');
          if (nextEtag) etags.set(caseId, nextEtag);
          handledByCaseEndpoint = true;
        } else if (res.status !== 404 && res.status !== 501) {
          await http.check(res, 'proposeAction');
        }
      } catch (e) {
        if (typeof (e as U.Problem)?.status === 'number') throw e;
      }
      if (!handledByCaseEndpoint) {
        await http.request('proposeAction', C.ActionSchema, { key, body: actionPayload });
      }
      emit({ type: 'case.updated', caseId }); emit({ type: 'rows.changed' });
    },
    async command(caseId, cmd, key, body) {
      try {
        if (cmd === 'confirmFix') {
          const snap = caseSnapshots.get(caseId);
          if (snap && snap.case.state !== 'verifying') {
            const headers = new Headers({
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'Idempotency-Key': `${key}-verify`.slice(0, 128),
            });
            const currentEtag = etags.get(caseId);
            if (currentEtag) headers.set('If-Match', currentEtag);
            try {
              const verifyRes = await http.fetcher(`${http.base}/v1/cases/${encodeURIComponent(caseId)}/verify`, {
                method: 'POST', credentials: 'include', headers, body: '{}',
              });
              if (verifyRes.ok) {
                const verifyEtag = verifyRes.headers.get('ETag');
                if (verifyEtag) etags.set(caseId, verifyEtag);
                else {
                  try {
                    const parsed = await verifyRes.json() as { case?: { version?: number } };
                    if (parsed?.case?.version) etags.set(caseId, `"${parsed.case.version}"`);
                  } catch { /* ignore */ }
                }
              } else if (verifyRes.status !== 404 && verifyRes.status !== 501) {
                await http.check(verifyRes, 'confirmFix');
              }
            } catch (e) {
              if (typeof (e as U.Problem)?.status === 'number') throw e;
            }
          }
          const { etag } = await http.request('confirmFix', C.VerificationResultSchema, {
            params: { caseId },
            key,
            etag: etags.get(caseId),
            body: {
              ...(body?.problemId ? { problemId: body.problemId } : {}),
              method: body?.method ?? 'human_override',
              summary: (body?.summary ?? 'Fix verified by staff').trim(),
            },
          });
          if (etag) etags.set(caseId, etag); else etags.delete(caseId);
        } else if (cmd === 'cancel') {
          const { etag } = await http.request('cancelCase', C.CaseCommandResultSchema, {
            params: { caseId },
            key,
            etag: etags.get(caseId),
            body: {
              reason: body?.reason ?? 'other',
              ...(body?.duplicateOfCaseId ? { duplicateOfCaseId: body.duplicateOfCaseId } : {}),
              ...(body?.note ? { note: body.note } : {}),
            },
          });
          if (etag) etags.set(caseId, etag); else etags.delete(caseId);
        } else if (cmd === 'reopen') {
          const { etag } = await http.request('reopenCase', C.CaseCommandResultSchema, {
            params: { caseId },
            key,
            etag: etags.get(caseId),
            body: { reason: (body?.reason ?? 'Reopened by staff').trim() },
          });
          if (etag) etags.set(caseId, etag); else etags.delete(caseId);
        } else {
          const id = ({ claim: 'claimCase', release: 'releaseCase', escalate: 'escalateCase', takeOver: 'setCaseAgentMode', handBack: 'setCaseAgentMode' } as const)[cmd];
          const payload = cmd === 'takeOver' ? { mode: 'paused' } : cmd === 'handBack' ? { mode: body?.mode } : body ?? {};
          const { etag } = await http.request(id, C.CaseCommandResultSchema, { params: { caseId }, key, body: payload, etag: etags.get(caseId) });
          // A response without a fresh ETag must be refreshed before another command.
          if (etag) etags.set(caseId, etag); else etags.delete(caseId);
        }
      } catch (e) {
        if ((e as U.Problem).status === 412 || (e as U.Problem).status === 409) { etags.delete(caseId); emit({ type: 'case.updated', caseId }); }
        throw e;
      }
      emit({ type: 'case.updated', caseId }); emit({ type: 'rows.changed' });
    },
    async *askCopilot(caseId, input, askOptions = {}) {
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort();
      askOptions.signal?.addEventListener('abort', abort, { once: true });
      if (askOptions.signal?.aborted) controller.abort();
      const key = askOptions.idempotencyKey ?? crypto.randomUUID();
      let expired = false;
      const deadline = setTimeout(() => { expired = true; controller.abort(); }, options.runTimeoutMs ?? 180_000);
      try {
        let runId: string; let cursor: string;
        const command = 'command' in input;
        if (command) {
          const { data } = await http.request('startAgentRun', C.AgentRunAcceptedSchema, { params: { caseId }, key, body: { purpose: input.command }, signal: controller.signal });
          runId = data.run.runId; cursor = data.cursor;
        } else {
          const { data } = await http.request('postCopilotMessage', C.CopilotMessageAcceptedSchema, { params: { caseId }, key,
            body: { clientMessageId: askOptions.clientMessageId ?? `trn_${crypto.randomUUID().replaceAll('-', '')}`, text: input.text }, signal: controller.signal });
          runId = data.runId; cursor = data.cursor;
        }
        const seqs = new Set<string>();
        for await (const e of stream(http, command ? 'streamAgentRunEvents' : 'streamCopilotEvents', C.AgentStreamEventSchema, {
          params: command ? { runId } : { caseId }, cursor, signal: controller.signal,
        })) {
          if (e.type === 'action.proposed') { if (e.data.caseId === caseId) emit({ type: 'case.updated', caseId }); continue; }
          const eventRun = 'runId' in e.data ? e.data.runId : e.data.run.id;
          if (eventRun !== runId) continue;
          if (e.type === 'copilot.delta') {
            const seq = `${e.data.turnId}:${e.data.seq}`;
            if (!seqs.has(seq)) {
              if (seqs.size >= 10_000) throw problem(502, 'Agent response exceeded stream limit');
              seqs.add(seq); yield { type: 'text', text: e.data.delta };
            }
          } else if (e.type === 'run.step') {
            yield { type: 'step', step: { id: `${runId}:${e.data.step.seq}`, label: e.data.step.summary, status: e.data.step.kind === 'error' ? 'failed' : e.data.step.durationMs === null ? 'running' : 'done' } };
          } else if (e.type === 'copilot.message') {
            const message = { ...mapCopilotTurn(e.data.turn), runId, citations: e.data.citations, unsupportedClaims: e.data.unsupportedClaims, proposedActionIds: e.data.proposedActionIds };
            finalMessages.set(message.id, message); finalCases.set(message.id, caseId);
            yield { type: 'done', message };
            return;
          } else if (e.type === 'run.failed') throw problem(503, 'Agent run failed', e.data.run.outcome.error?.message);
          else if (e.type === 'run.completed') {
            let draft: string | null = null;
            if (command && input.command === 'draft_guest_reply') {
              const { data } = await http.request('getAgentRun', C.AgentRunViewSchema, { params: { runId }, signal: controller.signal });
              if (data.run.outcome.plan?.guestReply) { draft = data.run.outcome.plan.guestReply.text; yield { type: 'draft', draft }; }
            }
            const result: U.CopilotMessage = { id: runId, runId, feedbackTarget: { kind: 'run', id: runId }, role: draft ? 'station' : 'system', text: e.data.run.outcome.summary ?? 'Run completed without a chat response', steps: [], draft, at: e.data.run.finishedAt ?? e.occurredAt };
            runResults.set(caseId, [...(runResults.get(caseId) ?? []).filter(m => m.id !== runId), result]);
            yield { type: 'result', runId, summary: e.data.run.outcome.summary };
            return;
          }
        }
      } catch (e) { if (expired) throw problem(504, 'Agent response timed out', 'The accepted run may still be processing. Retry the same intent to resume.'); throw e; }
      finally { clearTimeout(deadline); controller.abort(); active.delete(controller); askOptions.signal?.removeEventListener('abort', abort); }
      if (expired) throw problem(504, 'Agent response timed out', 'The accepted run may still be processing. Retry the same intent to resume.');
    },
    async sendFeedback(caseId, feedback, key) {
      await http.request('createFeedback', C.FeedbackSchema, { body: mapFeedbackRequest(caseId, feedback), key });
    },
    subscribeCase(caseId, on, onLive, onProblem) {
      const controller = new AbortController(); active.add(controller);
      onLive?.('reconnecting');
      void (async () => {
        try {
          for await (const _frame of stream(http, 'streamCaseEvents', C.DomainEventFrameSchema, { params: { caseId }, signal: controller.signal,
            onLive, onReconnect: () => on({ type: 'case.updated', caseId }),
          })) on({ type: 'case.updated', caseId });
        } catch (e) { if (!controller.signal.aborted) { onLive?.('stale'); onProblem?.(e as U.Problem); } }
        finally { active.delete(controller); }
      })();
      return () => { controller.abort(); active.delete(controller); };
    },
    subscribe(on, onLive, onProblem) {
      const listener = { on, live: onLive, error: onProblem }; listeners.add(listener); onLive?.(health);
      if (!subscription) {
        subscription = new AbortController(); const controller = subscription;
        void (async () => {
          try {
            for await (const frame of stream(http, 'streamStaffEvents', C.ChangeNoticeFrameSchema, { signal: controller.signal, onLive: live,
              onReconnect: () => { emit({ type: 'rows.changed' }); emitAllCases(); },
            })) {
              if (frame.data.caseId) emit({ type: 'case.updated', caseId: frame.data.caseId });
              emit({ type: 'rows.changed' });
            }
          } catch (e) { if (!controller.signal.aborted) { live('stale'); listeners.forEach(l => l.error?.(e as U.Problem)); } }
          finally { if (subscription === controller) subscription = undefined; }
        })();
      }
      return () => { listeners.delete(listener); if (!listeners.size) { subscription?.abort(); subscription = undefined; } };
    },
  };
  function emitAllCases() { for (const caseId of openCases) emit({ type: 'case.updated', caseId }); }
  return client;
}
