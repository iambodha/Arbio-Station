/**
 * Test doubles for provider/context ports. Dummy data only; no network, no credentials.
 */
import type {
  AudioInput, ContextRepository, DocumentDisclosure, Guidance, KnowledgeDocument, Language, ProviderCallbacks, ProviderHealth, Role,
  SourceReference, SupervisorInput, SupervisorResult, TranscriptionConnection, TranscriptItem, TranslationConnection, VoiceConnection
} from '@arbio-station/voice-contracts';
import type { ContextPort, ProviderPort } from '../ports';

export interface FakeConnection {
  kind: 'voice' | 'stt' | 'translation';
  options: Record<string, unknown>;
  callbacks: ProviderCallbacks;
  frames: AudioInput[];
  texts: string[];
  guided: Guidance[];
  /** Histories passed to `restoreContext` (voice connections only). */
  restored: TranscriptItem[][];
  interrupts: number;
  closed: boolean;
  /** Optional provider-like behaviour run synchronously inside `interrupt()`. */
  onInterrupt?: () => void;
}

export interface FakeProviders extends ProviderPort {
  connections: FakeConnection[];
  supervisorCalls: SupervisorInput[];
  supervisorResult: SupervisorResult | (() => Promise<SupervisorResult>);
  failNext: Set<'voice' | 'stt' | 'translation'>;
  hangNextClose: boolean;
  open(kind: FakeConnection['kind']): FakeConnection[];
}

export function createFakeProviders(caps: Partial<ProviderPort['capabilities']> = {}): FakeProviders {
  const capabilities = { voice: true, transcription: true, translation: true, supervisor: true, vonage: false, ...caps };
  const connections: FakeConnection[] = [];
  const failNext = new Set<'voice' | 'stt' | 'translation'>();
  const fake: FakeProviders = {
    capabilities,
    connections,
    supervisorCalls: [],
    supervisorResult: { action: 'wait', text: '', sourceIds: [], uncertainties: [] },
    failNext,
    hangNextClose: false,
    open: kind => connections.filter(c => c.kind === kind && !c.closed),
    health: (): ProviderHealth[] => [
      { id: 'gemini', label: 'Gemini (fake)', configured: capabilities.voice, state: capabilities.voice ? 'ready' : 'unconfigured' },
      { id: 'gradium', label: 'Gradium (fake)', configured: capabilities.transcription, state: capabilities.transcription ? 'ready' : 'unconfigured' }
    ],
    async connectVoice(language: Language, modeEpoch: number, callbacks: ProviderCallbacks): Promise<VoiceConnection> {
      return make('voice', { language, modeEpoch }, callbacks);
    },
    async connectTranscription(options, callbacks): Promise<TranscriptionConnection> {
      return make('stt', options, callbacks);
    },
    async connectTranslation(options, callbacks): Promise<TranslationConnection> {
      return make('translation', options, callbacks);
    },
    async supervise(input: SupervisorInput): Promise<SupervisorResult> {
      fake.supervisorCalls.push(input);
      const result = fake.supervisorResult;
      return typeof result === 'function' ? result() : result;
    },
    async createRoom() { return { sessionId: 'vonage-dummy-session' }; },
    async createRoomToken(_sessionId: string, role: Role) { return `dummy-room-token-${role}`; },
    vonageApplicationId: 'dummy-app-id'
  };

  function make(kind: FakeConnection['kind'], options: object, callbacks: ProviderCallbacks): VoiceConnection & TranslationConnection & TranscriptionConnection {
    if (failNext.has(kind)) { failNext.delete(kind); throw new Error('fake connect failure'); }
    const conn: FakeConnection = { kind, options: { ...options }, callbacks, frames: [], texts: [], guided: [], restored: [], interrupts: 0, closed: false };
    connections.push(conn);
    return {
      sendAudio: frame => { if (conn.closed) throw new Error('closed'); conn.frames.push(frame); },
      sendText: text => { conn.texts.push(text); },
      guide: guidance => { conn.guided.push(guidance); },
      ...(kind === 'voice' ? { restoreContext: (items: TranscriptItem[]) => { conn.restored.push(structuredClone(items)); } } : {}),
      interrupt: () => { conn.interrupts += 1; conn.onInterrupt?.(); },
      close: () => {
        conn.closed = true;
        if (fake.hangNextClose) { fake.hangNextClose = false; return new Promise<void>(() => undefined); }
        return Promise.resolve();
      }
    };
  }
  return fake;
}

export const DEMO_UNIT = 'demo-unit-01';

export const wifiSource: SourceReference = {
  id: 'src-wifi', title: 'Synthetic house guide', page: 2, unitId: DEMO_UNIT, version: 'v1',
  excerpt: 'Wi-Fi network DUMMY-NET.', kind: 'house', maySpeak: true, mayDisplay: true
};
export const privateHistory: SourceReference = {
  id: 'src-history', title: 'Synthetic history', unitId: DEMO_UNIT, version: 'v1',
  excerpt: 'Earlier synthetic case.', kind: 'history', maySpeak: false, mayDisplay: false
};
export const otherUnitSource: SourceReference = { ...wifiSource, id: 'src-other', unitId: 'other-unit' };

export interface FakeContext extends ContextPort {
  sources: SourceReference[];
  documents: KnowledgeDocument[];
  searches: { query: string; unitId: string }[];
  approvals: { id: string; unitId: string; disclosure?: DocumentDisclosure }[];
  /** Thrown by the next ingest/approve call (e.g. a coded repository error). */
  failNextIngest?: unknown;
  failNextApprove?: unknown;
}

export function createFakeContext(sources: SourceReference[] = [wifiSource, privateHistory, otherUnitSource]): FakeContext {
  const documents: KnowledgeDocument[] = [];
  const ctx: FakeContext = {
    sources, documents, searches: [], approvals: [],
    repository: {
      async search(query: string, unitId: string) { ctx.searches.push({ query, unitId }); return ctx.sources; },
      async list(unitId: string) { return documents.filter(d => d.unitId === unitId); },
      async ingestPdf(bytes: Uint8Array, input: { title: string; unitId: string }) {
        if (ctx.failNextIngest !== undefined) { const error = ctx.failNextIngest; delete ctx.failNextIngest; throw error; }
        const doc: KnowledgeDocument = { id: `doc-${documents.length + 1}`, title: input.title, unitId: input.unitId, version: 'v1', kind: 'house', pages: [{ page: 1, text: `bytes:${bytes.byteLength}` }], approved: false, createdAt: new Date(0).toISOString(), disclosure: { maySpeak: false, mayDisplay: false } };
        documents.push(doc);
        return doc;
      },
      async approve(id: string, unitId: string, disclosure?: DocumentDisclosure) {
        if (ctx.failNextApprove !== undefined) { const error = ctx.failNextApprove; delete ctx.failNextApprove; throw error; }
        ctx.approvals.push(disclosure ? { id, unitId, disclosure: { ...disclosure } } : { id, unitId });
        const doc = documents.find(d => d.id === id && d.unitId === unitId);
        if (!doc) throw Object.assign(new Error('not found'), { code: 'DOCUMENT_NOT_FOUND' });
        doc.approved = true;
        if (disclosure) doc.disclosure = { ...disclosure };
        return doc;
      }
    } satisfies ContextRepository,
    buildLocalGuidance: (input: SupervisorInput): SupervisorResult => {
      const source = input.sources.find(s => s.unitId === input.session.unitId && s.maySpeak);
      return source
        ? { action: 'answer', text: `Demo: ${source.excerpt}`, sourceIds: [source.id], uncertainties: [], screenCard: { id: 'c', kind: 'source', title: source.title, body: source.excerpt, sourceIds: [source.id] } }
        : { action: 'wait', text: '', sourceIds: [], uncertainties: ['no source'] };
    }
  };
  return ctx;
}

export const pcmBase64 = (bytes = 640): string => Buffer.alloc(bytes, 1).toString('base64');
