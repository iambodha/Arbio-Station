/**
 * Wires the voice server's Arbio side: code guard, API access, persistent outbox, ticket
 * proposals, conversation sync, voice tools and the trace log. `attach` binds it to the session
 * controller, `setHub` to the WebSocket hub (both exist only after this is built).
 */
import type { ConversationUpsert, GuestCaseInput, IntentInput } from '@arbio-station/api-client';
import { guardDeep, type ContextPort, type SessionController } from '@arbio-station/core';
import type { ExecutionTraceStep, TicketProposal } from '@arbio-station/voice-protocol';
import { describeError, isRetryable, type ArbioApi } from './arbio/api.ts';
import { CodeGuard } from './arbio/codeGuard.ts';
import { GuestDirectory } from './arbio/guests.ts';
import { createConcierge, type ConciergeDeps } from './concierge.ts';
import { ConversationSync } from './conversations.ts';
import { Outbox, type OutboxItem } from './outbox.ts';
import { modelNotice, PROPOSAL_LINES, ProposalBook, type ProposalNotice, proposalRef } from './proposals.ts';
import { createVoiceTools, type VoiceTools } from './tools.ts';
import { TraceLog } from './traces.ts';

export interface VoiceServicesOptions {
  api: ArbioApi | null;
  outboxDir: string;
  tavilyApiKey?: string;
  concierge?: Omit<ConciergeDeps, 'tavilyApiKey'>;
  grantSecret?: string;
  /** How long an operator/human token minted from a grant stays valid (default 1 h). */
  staffTokenTtlMs?: number;
  conversationDebounceMs?: number;
  transcriptWaitMs?: number;
  outboxBaseDelayMs?: number;
  outboxMaxDelayMs?: number;
  now?: () => number;
  warn?: (message: string) => void;
}

export interface VoiceServices {
  readonly guard: CodeGuard;
  readonly api: ArbioApi | null;
  readonly guests: GuestDirectory;
  readonly outbox: Outbox;
  readonly proposals: ProposalBook;
  readonly conversations: ConversationSync;
  readonly tools: VoiceTools;
  readonly traces: TraceLog;
  readonly grantSecret: string | undefined;
  readonly staffTokenTtlMs: number;
  /** The core's context port: API-backed facts, the model code guard and the tool executor. */
  readonly context: ContextPort;
  attach(controller: SessionController): void;
  setHub(hub: { ticketProposal(sessionId: string, proposal: TicketProposal): void }): void;
  redactTrace(sessionId: string, step: ExecutionTraceStep): ExecutionTraceStep;
  close(): Promise<void>;
}

export function createVoiceServices(options: VoiceServicesOptions): VoiceServices {
  const warn = options.warn ?? (() => undefined);
  const guard = new CodeGuard();
  let controller: SessionController | null = null;
  let hub: { ticketProposal(sessionId: string, proposal: TicketProposal): void } | null = null;
  const record = (sessionId: string) => controller?.store.get(sessionId);

  // Late-bound: the outbox reports deliveries to the proposal book and the conversation sync.
  let proposals: ProposalBook;
  let conversations: ConversationSync;

  const outbox = new Outbox({
    dir: options.outboxDir,
    deliver: async (item: OutboxItem) => {
      const api = options.api;
      if (!api) throw Object.assign(new Error('Arbio API not configured'), { name: 'NotConfigured' });
      if (item.kind === 'guest_case') return api.intake.guestCase(item.body as GuestCaseInput);
      if (item.kind === 'intent') return api.intake.intent(item.body as IntentInput);
      return api.intake.conversation(item.body as ConversationUpsert);
    },
    retryable: isRetryable,
    describe: describeError,
    onDelivered: (item, result) => {
      proposals.delivered(item, result);
      conversations.delivered(item);
    },
    onFailed: (item, error, willRetry) => {
      warn(`Outbox: ${item.kind} not delivered yet (${describeError(error)}); ${willRetry ? 'will retry' : 'moved to failed/'}.`);
      proposals.failed(item, willRetry);
    },
    ...(options.outboxBaseDelayMs !== undefined ? { baseDelayMs: options.outboxBaseDelayMs } : {}),
    ...(options.outboxMaxDelayMs !== undefined ? { maxDelayMs: options.outboxMaxDelayMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    warn
  });

  const guests = new GuestDirectory({
    api: options.api,
    guard,
    lookup: sessionId => {
      const found = record(sessionId);
      return found ? { status: found.status, ...(found.reservationId ? { reservationId: found.reservationId } : {}), ...(found.verification ? { verification: found.verification } : {}) } : undefined;
    },
    ...(options.now ? { now: options.now } : {}),
    warn
  });

  const say = (sessionId: string, notice: ProposalNotice, proposal: TicketProposal): void => {
    const current = record(sessionId);
    if (!controller || !current || current.status !== 'active') return;
    if (notice === 'sent') {
      guests.invalidateTickets(sessionId);
      conversations.flush(sessionId);
    }
    let spoken = false;
    try { spoken = controller.runtime(sessionId).notifyModel(modelNotice(notice, proposal)); } catch { spoken = false; }
    if (spoken) return;
    // No live voice (typed chat, or voice unavailable): the guest reads it in the conversation.
    const lines = notice === 'sent' && !proposal.ticketId ? PROPOSAL_LINES.sent_no_id : PROPOSAL_LINES[notice];
    try {
      controller.store.appendTranscript(sessionId, {
        participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: current.language,
        text: lines[current.language](proposalRef(proposal) ?? ''), sourceIds: [], delivery: 'generated', recipient: 'guest',
        provider: 'arbio-intake', modeEpoch: current.modeEpoch, final: true
      });
    } catch { /* the session ended meanwhile */ }
  };

  proposals = new ProposalBook({
    outbox,
    guard,
    onChange: (sessionId, proposal) => hub?.ticketProposal(sessionId, proposal),
    onNotice: say,
    ...(options.now ? { now: options.now } : {})
  });

  conversations = new ConversationSync({
    outbox,
    guard,
    record,
    ticketIds: sessionId => proposals.ticketIds(sessionId),
    summary: sessionId => {
      const current = record(sessionId);
      if (!current) return null;
      const turns = current.transcript.filter(item => item.final && !item.supersededBy && (item.kind === 'original' || item.kind === 'assistant')).length;
      const sent = proposals.summaries(sessionId);
      const parts = [`Voice conversation (${current.language}), ${turns} turn${turns === 1 ? '' : 's'}.`];
      for (const item of sent) {
        const outcome = item.status === 'sent' ? `sent${item.ticketId ? ` as ${item.ticketId}` : ''}`
          : item.status === 'declined' ? 'declined by the guest'
          : item.status === 'awaiting_confirmation' ? 'proposed, not confirmed'
          : item.status === 'failed' ? 'confirmed, not delivered yet' : 'confirmed, sending';
        parts.push(`Report: ${item.summary} (${outcome}).`);
      }
      if (sent.length === 0) parts.push('Nothing was sent to the team.');
      return parts.join(' ').slice(0, 4_000);
    },
    ...(options.conversationDebounceMs !== undefined ? { debounceMs: options.conversationDebounceMs } : {})
  });

  const concierge = createConcierge({ ...(options.concierge ?? {}), ...(options.tavilyApiKey ? { tavilyApiKey: options.tavilyApiKey } : {}) });
  const tools = createVoiceTools({
    guests, proposals, concierge, guard, record,
    ...(options.now ? { now: options.now } : {}),
    ...(options.transcriptWaitMs !== undefined ? { transcriptWaitMs: options.transcriptWaitMs } : {})
  });
  const redactTrace = (sessionId: string, step: ExecutionTraceStep): ExecutionTraceStep =>
    guardDeep(step, text => guard.forStorage(sessionId, text));
  const traces = new TraceLog(redactTrace);

  const context: ContextPort = {
    repository: { search: (query, unitId, sessionId) => tools.search(query, unitId, sessionId) },
    guardModelText: (sessionId, text) => guard.forModel(sessionId, text),
    executeVoiceTool: input => tools.execute(input)
  };

  return {
    guard, api: options.api, guests, outbox, proposals, conversations, tools, traces, context,
    grantSecret: options.grantSecret,
    staffTokenTtlMs: options.staffTokenTtlMs ?? 60 * 60_000,
    redactTrace,
    attach(bound) {
      controller = bound;
      bound.subscribe({
        snapshotChanged: sessionId => {
          if (bound.store.get(sessionId)) { conversations.changed(sessionId); return; }
          // Purged: forget everything kept for it.
          conversations.forget(sessionId);
          proposals.forget(sessionId);
          guests.forget(sessionId);
          guard.forget(sessionId);
          traces.forget(sessionId);
        },
        guidance: () => undefined,
        audio: () => undefined,
        stopped: () => undefined,
        trace: (sessionId, step) => { traces.record(sessionId, step); }
      });
    },
    setHub(bound) { hub = bound; },
    async close() {
      conversations.close();
      await outbox.close();
    }
  };
}
