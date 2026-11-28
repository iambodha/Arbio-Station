import type {
  CaseDraftSnapshot,
  ExecutionTraceStep,
  GuestTicketStatusView,
  Guidance,
  ServerEvent,
  SessionSnapshot,
  TranscriptItem
} from '@arbio-station/voice-contracts';
import { participantLabel } from './routing';

export type ConnectionState = 'idle' | 'connecting' | 'authenticating' | 'connected' | 'reconnecting' | 'disconnected' | 'closed';
export type MicrophoneState = 'idle' | 'acquiring' | 'capturing' | 'muted' | 'denied' | 'unavailable' | 'stopped';
export type PlaybackState = 'idle' | 'queued' | 'playing' | 'blocked' | 'interrupted';
export type PeerState = 'inactive' | 'connecting' | 'connected' | 'degraded' | 'failed' | 'closed';

export interface ClientError {
  code: string;
  message: string;
}

export interface ClientState {
  connection: ConnectionState;
  snapshot: SessionSnapshot | null;
  guidance: Guidance[];
  traceSteps: ExecutionTraceStep[];
  caseDraft: CaseDraftSnapshot | null;
  guestTickets: GuestTicketStatusView[];
  microphone: MicrophoneState;
  inputLevel: number;
  playback: PlaybackState;
  peer: PeerState;
  originalsEnabled: boolean;
  unaccountedPlaybackLosses: number;
  lastError: ClientError | null;
  reconnectAttempt: number;
}

export const initialClientState: ClientState = {
  connection: 'idle',
  snapshot: null,
  guidance: [],
  traceSteps: [],
  caseDraft: null,
  guestTickets: [],
  microphone: 'idle',
  inputLevel: 0,
  playback: 'idle',
  peer: 'inactive',
  originalsEnabled: false,
  unaccountedPlaybackLosses: 0,
  lastError: null,
  reconnectAttempt: 0
};

export type ClientAction =
  | { type: 'connection'; connection: ConnectionState; reconnectAttempt?: number }
  | { type: 'snapshot'; snapshot: SessionSnapshot }
  | { type: 'guidance'; guidance: Guidance }
  | { type: 'trace-step'; step: ExecutionTraceStep }
  | { type: 'trace-replace'; steps: ExecutionTraceStep[] }
  | { type: 'trace-clear' }
  | { type: 'case-draft'; draft: CaseDraftSnapshot | null }
  | { type: 'ticket-status'; tickets: GuestTicketStatusView[] }
  | { type: 'upsert-guest-ticket'; ticket: GuestTicketStatusView }
  | { type: 'server-error'; error: ClientError }
  | { type: 'local-error'; error: ClientError }
  | { type: 'clear-error' }
  | { type: 'microphone'; microphone: MicrophoneState }
  | { type: 'input-level'; level: number }
  | { type: 'playback'; playback: PlaybackState }
  | { type: 'peer'; peer: PeerState }
  | { type: 'originals-enabled'; enabled: boolean }
  | { type: 'unaccounted-playback-loss' }
  | { type: 'reset-media' };

const MAX_GUIDANCE = 100;
const MAX_TRACE_STEPS = 250;

function upsertGuidance(existing: Guidance[], next: Guidance): Guidance[] {
  const index = existing.findIndex((item) => item.id === next.id);
  const copy = index === -1 ? [...existing, next] : existing.map((item) => (item.id === next.id ? next : item));
  return copy.slice(-MAX_GUIDANCE);
}

function compareTraceSteps(a: ExecutionTraceStep, b: ExecutionTraceStep): number {
  const timeA = Date.parse(a.startedAt);
  const timeB = Date.parse(b.startedAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  return 0;
}

function upsertTraceStep(existing: ExecutionTraceStep[], next: ExecutionTraceStep): ExecutionTraceStep[] {
  const index = existing.findIndex((item) => item.id === next.id);
  const merged =
    index === -1
      ? [...existing, next]
      : existing.map((item) => (item.id === next.id ? next : item));
  merged.sort(compareTraceSteps);
  return merged.slice(-MAX_TRACE_STEPS);
}

function replaceTraceSteps(steps: ExecutionTraceStep[]): ExecutionTraceStep[] {
  const byId = new Map<string, ExecutionTraceStep>();
  for (const step of steps) {
    byId.set(step.id, step);
  }
  const merged = [...byId.values()];
  merged.sort(compareTraceSteps);
  return merged.slice(-MAX_TRACE_STEPS);
}

export function clientReducer(state: ClientState, action: ClientAction): ClientState {
  switch (action.type) {
    case 'connection':
      return {
        ...state,
        connection: action.connection,
        reconnectAttempt: action.reconnectAttempt ?? (action.connection === 'reconnecting' ? state.reconnectAttempt : 0)
      };
    case 'snapshot':
      return {
        ...state,
        snapshot: action.snapshot,
        inputLevel: action.snapshot.status === 'ended' ? 0 : state.inputLevel,
        playback: action.snapshot.status === 'ended' ? 'idle' : state.playback
      };
    case 'guidance':
      return { ...state, guidance: upsertGuidance(state.guidance, action.guidance) };
    case 'trace-step':
      return { ...state, traceSteps: upsertTraceStep(state.traceSteps, action.step) };
    case 'trace-replace':
      return { ...state, traceSteps: replaceTraceSteps(action.steps) };
    case 'trace-clear':
      return { ...state, traceSteps: [] };
    case 'case-draft':
      return { ...state, caseDraft: action.draft };
    case 'ticket-status':
      return { ...state, guestTickets: action.tickets };
    case 'upsert-guest-ticket': {
      const exists = state.guestTickets.some((item) => item.ticketId === action.ticket.ticketId);
      const guestTickets = exists
        ? state.guestTickets.map((item) => (item.ticketId === action.ticket.ticketId ? action.ticket : item))
        : [action.ticket, ...state.guestTickets];
      return { ...state, guestTickets };
    }
    case 'server-error':
    case 'local-error':
      return { ...state, lastError: action.error };
    case 'clear-error':
      return { ...state, lastError: null };
    case 'microphone':
      return { ...state, microphone: action.microphone, inputLevel: action.microphone === 'capturing' ? state.inputLevel : 0 };
    case 'input-level':
      return { ...state, inputLevel: Math.max(0, Math.min(1, action.level)) };
    case 'playback':
      return { ...state, playback: action.playback };
    case 'peer':
      return { ...state, peer: action.peer };
    case 'originals-enabled':
      return { ...state, originalsEnabled: action.enabled };
    case 'unaccounted-playback-loss':
      return { ...state, unaccountedPlaybackLosses: state.unaccountedPlaybackLosses + 1 };
    case 'reset-media':
      return { ...state, microphone: 'stopped', inputLevel: 0, playback: 'idle', peer: 'closed' };
    default:
      return state;
  }
}

/** Conservative currency gate: a mode epoch mismatch or newer conversation version makes pending guidance stale. */
export function isGuidanceCurrent(guidance: Guidance, snapshot: SessionSnapshot): boolean {
  if (guidance.status === 'discarded') return false;
  if (guidance.modeEpoch !== snapshot.modeEpoch) return false;
  return guidance.basedOnVersion === snapshot.version;
}

export function guidanceStalenessReason(guidance: Guidance, snapshot: SessionSnapshot): string | null {
  if (guidance.status === 'discarded') return guidance.discardReason ?? 'Discarded';
  if (guidance.modeEpoch !== snapshot.modeEpoch) return 'Stale after a mode change';
  if (guidance.basedOnVersion !== snapshot.version) return 'Conversation changed before this guidance was used';
  return null;
}

export interface CaptionRow {
  id: string;
  role: TranscriptItem['role'];
  speaker: string;
  kind: TranscriptItem['kind'];
  kindLabel: string;
  language: TranscriptItem['language'];
  text: string;
  timestamp: string;
  delivery: TranscriptItem['delivery'];
  final: boolean;
  revision: number;
  superseded: boolean;
  correctedBy?: string;
  modeEpoch: number;
}

function captionKindLabel(kind: TranscriptItem['kind']): string {
  if (kind === 'original') return 'Original';
  if (kind === 'translation') return 'Translation';
  if (kind === 'assistant') return 'Arbio Station';
  return 'Notice';
}

function compareTranscriptItems(a: TranscriptItem, b: TranscriptItem): number {
  const time = Date.parse(a.timestamp) - Date.parse(b.timestamp);
  if (Number.isFinite(time) && time !== 0) return time;
  return a.id.localeCompare(b.id);
}

const MAX_COALESCED_SPEECH_GAP_MS = 2_500;
const MAX_COALESCED_SPEECH_CHARS = 320;

function joinSpeechFragments(left: string, right: string): string {
  const a = left.trim();
  const b = right.trim();
  if (!a) return b;
  if (!b) return a;
  if (/^[,.;:!?)]/.test(b)) return `${a}${b}`;
  return `${a} ${b}`;
}

function canCoalesceOriginalSpeech(
  prev: CaptionRow,
  prevLastMs: number,
  prevProvider: string,
  next: TranscriptItem,
  superseded: boolean
): boolean {
  if (prev.kind !== 'original' || next.kind !== 'original') return false;
  if (prev.superseded || superseded) return false;
  if (prev.revision > 0 || next.revision > 0 || Boolean(next.supersedes)) return false;
  if (prevProvider === 'typed' || next.provider === 'typed') return false;
  if (prev.role !== next.role || prev.language !== next.language || prev.modeEpoch !== next.modeEpoch) return false;
  if (/[.!?…]\s*$/u.test(prev.text)) return false;
  if (prev.text.length + 1 + next.text.length > MAX_COALESCED_SPEECH_CHARS) return false;
  const nextMs = Date.parse(next.timestamp);
  if (!Number.isFinite(prevLastMs) || !Number.isFinite(nextMs)) return false;
  const gap = nextMs - prevLastMs;
  return gap >= 0 && gap <= MAX_COALESCED_SPEECH_GAP_MS;
}

/**
 * Builds the current caption view while preserving correction provenance. Superseded
 * rows can be retained for the restricted inspector but are hidden from the compact
 * participant view so a correction does not resurface as current speech.
 * Contiguous word-by-word STT fragments from the same speaker within a short utterance
 * window are smoothly joined into natural sentences.
 */
export function buildCaptionRows(items: TranscriptItem[], includeSuperseded = false): CaptionRow[] {
  const corrections = new Map<string, string>();
  for (const item of items) {
    if (item.supersedes) corrections.set(item.supersedes, item.id);
  }

  const sorted = [...items]
    .sort(compareTranscriptItems)
    .filter((item) => includeSuperseded || !corrections.has(item.id));

  const rows: CaptionRow[] = [];
  let prevLastMs = Number.NaN;
  let prevProvider = '';

  for (const item of sorted) {
    const correctedBy = corrections.get(item.id);
    const superseded = correctedBy !== undefined;
    const prev = rows[rows.length - 1];

    if (prev && canCoalesceOriginalSpeech(prev, prevLastMs, prevProvider, item, superseded)) {
      prev.text = joinSpeechFragments(prev.text, item.text);
      prev.final = item.final;
      prevLastMs = Date.parse(item.timestamp);
      prevProvider = item.provider;
      continue;
    }

    const row: CaptionRow = {
      id: item.id,
      role: item.role,
      speaker: participantLabel(item.role),
      kind: item.kind,
      kindLabel: captionKindLabel(item.kind),
      language: item.language,
      text: item.text,
      timestamp: item.timestamp,
      delivery: item.delivery,
      final: item.final,
      revision: item.revision,
      superseded,
      modeEpoch: item.modeEpoch
    };
    if (correctedBy !== undefined) row.correctedBy = correctedBy;
    rows.push(row);
    prevLastMs = Date.parse(item.timestamp);
    prevProvider = item.provider;
  }

  return rows;
}

export function reduceServerEvent(state: ClientState, event: ServerEvent): ClientState {
  if (event.type === 'snapshot') return clientReducer(state, { type: 'snapshot', snapshot: event.session });
  if (event.type === 'guidance') return clientReducer(state, { type: 'guidance', guidance: event.guidance });
  if (event.type === 'case_draft') return clientReducer(state, { type: 'case-draft', draft: event.draft });
  if (event.type === 'ticket_status') return clientReducer(state, { type: 'ticket-status', tickets: event.tickets });
  if (event.type === 'trace') return clientReducer(state, { type: 'trace-step', step: event.step });
  if (event.type === 'error') return clientReducer(state, { type: 'server-error', error: { code: event.code, message: event.message } });
  return state;
}
