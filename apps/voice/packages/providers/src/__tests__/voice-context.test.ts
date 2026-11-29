import {
  Behavior,
  FunctionResponseScheduling,
  InteractionStatus,
  LiveServerMessage,
  ThinkingLevel,
  type GoogleGenAIOptions,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendClientContentParameters,
  type LiveSendToolResponseParameters,
} from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import type {
  Guidance,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  SourceReference,
  TranscriptItem,
  VoiceContextRequest,
  VoiceContextResult,
} from '@arbio-station/voice-protocol';
import {
  CONTEXT_LOOKUP_TOOL_NAME,
  DEFAULT_GEMINI_VOICE_NAME,
  DEFAULT_GEMINI_VOICE_TEMPERATURE,
  MAX_CALLS_PER_TOOL_MESSAGE,
  MAX_CONCURRENT_CONTEXT_REQUESTS,
  MAX_CONTEXT_EXCERPT_LENGTH,
  MAX_CONTEXT_MESSAGE_LENGTH,
  MAX_CONTEXT_QUERIES_PER_SESSION,
  MAX_CONTEXT_QUERY_LENGTH,
  MAX_CONTEXT_SOURCES,
  MAX_CONTEXT_TITLE_LENGTH,
  MAX_TOOL_CALLS_PER_WIRE_MESSAGE,
  connectVoice,
} from '../voice.js';
import { pcmToBase64 } from '../audio.js';

const DUMMY_GOOGLE_KEY = 'AIzaSyDummyContextTestKey0123456789';

// Node 22 has Event but no global CloseEvent. Keep the simulated SDK close portable.
const closeEvent = (init: CloseEventInit): CloseEvent =>
  Object.assign(new Event('close'), { code: 1000, reason: '', wasClean: false, ...init });

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    googleApiKey: DUMMY_GOOGLE_KEY,
    liveModel: 'gemini-3.8-live',
    supervisorModel: 'gemini-3.5-flash',
    translationModel: 'gradium-s2s',
    publicBaseUrl: 'http://127.0.0.1:3001',
    ...overrides,
  };
}

function makePcm16(sampleCount = 160, seed = 17): Uint8Array {
  const bytes = new Uint8Array(sampleCount * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    view.setInt16(i * 2, ((i * 31 + seed) % 12000) - 6000, true);
  }
  return bytes;
}

function makeSource(overrides: Partial<SourceReference> = {}): SourceReference {
  return {
    id: 'approved-blankets',
    title: 'Synthetic House Guide',
    page: 2,
    unitId: 'unit-synthetic-1',
    version: '1',
    excerpt: 'Spare blankets are stored in the bedroom wardrobe.',
    kind: 'house',
    maySpeak: true,
    mayDisplay: true,
    ...overrides,
  };
}

function makeGuidance(overrides: Partial<Guidance> = {}): Guidance {
  return {
    id: 'guide-1',
    sessionId: 'sess-1',
    basedOnVersion: 1,
    modeEpoch: 1,
    action: 'answer',
    text: 'Check-out is at 11:00 unless arranged otherwise.',
    sourceIds: ['house-checkout'],
    uncertainties: [],
    createdAt: '2026-11-28T12:00:00.000Z',
    status: 'applied',
    ...overrides,
  };
}

function createHarnessCallbacks(extra: Partial<ProviderCallbacks> = {}) {
  const transcripts: Array<Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>> =
    [];
  const audios: Array<{
    pcm: Uint8Array;
    sampleRate: number;
    modeEpoch: number;
    recipient: 'guest' | 'human';
    source: 'arbio-station' | 'translation';
    itemId?: string;
  }> = [];
  const healths: ProviderHealth[] = [];
  const errors: Array<{ code: string; message: string }> = [];
  const contextRequests: VoiceContextRequest[] = [];
  const cancelledBatches: string[][] = [];
  let interrupted = 0;

  const callbacks: ProviderCallbacks = {
    onTranscript: (item) => transcripts.push(item),
    onAudio: (audio) => audios.push(audio),
    onHealth: (health) => healths.push(health),
    onError: (err) => errors.push(err),
    onInterrupted: () => {
      interrupted += 1;
    },
    ...extra,
  };

  return {
    callbacks,
    transcripts,
    audios,
    healths,
    errors,
    contextRequests,
    cancelledBatches,
    interruptedCount: () => interrupted,
    withContextCallbacks(): ProviderCallbacks {
      return {
        ...callbacks,
        onContextRequest: (req) => contextRequests.push(req),
        onContextCancelled: (ids) => cancelledBatches.push(ids),
        ...extra,
      };
    },
  };
}

describe('Voice context lookup contract, ProviderConfig wiring & Live lifecycle', () => {
  it('registers get_house_context (NON_BLOCKING) ONLY when callbacks.onContextRequest is supplied', async () => {
    expect(CONTEXT_LOOKUP_TOOL_NAME).toBe('get_house_context');

    // 1. Without onContextRequest -> no tools registered and prompt does not advertise get_house_context
    const withoutCb = createHarnessCallbacks();
    let configWithoutTool: LiveConnectConfig | undefined;
    const toolResponsesWithoutCb: LiveSendToolResponseParameters[] = [];

    const connWithout = await connectVoice(makeConfig(), 'en', 1, withoutCb.callbacks, {
      connectLiveSession: async (params) => {
        configWithoutTool = params.config;
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: () => undefined,
          sendToolResponse: (res) => toolResponsesWithoutCb.push(res),
          close: () => undefined,
        };
      },
    });

    expect(configWithoutTool?.tools).toBeUndefined();
    expect(JSON.stringify(configWithoutTool?.systemInstruction)).not.toContain(
      'Runtime read-only context tool available'
    );
    connWithout.provideContext?.('any-id', {
      status: 'ok',
      retryable: false,
      message: 'Should not send',
      sources: [makeSource()],
    });
    expect(toolResponsesWithoutCb).toHaveLength(0);
    await connWithout.close();

    // 2. With onContextRequest -> registers get_house_context with NON_BLOCKING and strict query schema;
    //    also ignores the direct deps.lookupContext hook when canonical callback is present.
    const withCb = createHarnessCallbacks();
    const directLookupSpy = vi.fn(async () => ({ facts: [] }));
    let configWithTool: LiveConnectConfig | undefined;
    let wireCallbacks: LiveCallbacks | undefined;

    const connWith = await connectVoice(
      makeConfig(),
      'en',
      1,
      withCb.withContextCallbacks(),
      {
        lookupContext: directLookupSpy,
        connectLiveSession: async (params) => {
          configWithTool = params.config;
          wireCallbacks = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: () => undefined,
            close: () => undefined,
          };
        },
      }
    );

    const declarations =
      configWithTool?.tools?.flatMap((t) =>
        'functionDeclarations' in t ? t.functionDeclarations ?? [] : []
      ) ?? [];
    expect(declarations).toHaveLength(1);
    expect(declarations[0]).toMatchObject({
      name: 'get_house_context',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        required: ['query'],
        additionalProperties: false,
      },
    });
    const sysText = JSON.stringify(configWithTool?.systemInstruction);
    expect(sysText).toContain('get_house_context');
    expect(sysText).toContain('once per distinct apartment fact');
    expect(sysText).not.toContain('Call it at most once when');

    wireCallbacks!.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'call-canonical-1', name: 'get_house_context', args: { query: 'blankets' } },
          ],
        },
      })
    );
    expect(withCb.contextRequests).toEqual([{ id: 'call-canonical-1', query: 'blankets' }]);
    expect(directLookupSpy).not.toHaveBeenCalled();

    await connWith.close();
  });

  it('honors ProviderConfig voiceName, voiceTemperature, and liveApiVersion with explicit defaults for regular vs extended-thinking', async () => {
    const rec = createHarnessCallbacks();
    const captured: Array<{
      clientOpts: GoogleGenAIOptions;
      model: string;
      config: LiveConnectConfig;
    }> = [];

    const makeGenAIFactory = () => (opts: GoogleGenAIOptions) => ({
      live: {
        connect: async (params: {
          model: string;
          config: LiveConnectConfig;
          callbacks: LiveCallbacks;
        }) => {
          captured.push({ clientOpts: opts, model: params.model, config: params.config });
          params.callbacks.onopen?.();
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: () => undefined,
            close: () => undefined,
          };
        },
      },
    });

    // 1. Regular gemini-3.8-live defaults: v1beta, default voice, temp 1.0, no thinkingConfig
    const regDefault = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      1,
      rec.callbacks,
      { createGenAI: makeGenAIFactory() }
    );
    await regDefault.close();

    expect(DEFAULT_GEMINI_VOICE_NAME).toBe('Puck');
    expect(DEFAULT_GEMINI_VOICE_TEMPERATURE).toBe(1.0);

    expect(captured[0]?.clientOpts.httpOptions?.apiVersion).toBe('v1beta');
    expect(captured[0]?.model).toBe('gemini-3.8-live');
    expect(
      captured[0]?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName
    ).toBe('Puck');
    expect(captured[0]?.config.temperature).toBe(1.0);
    expect(captured[0]?.config.thinkingConfig).toBeUndefined();

    // 2. Extended-thinking defaults: v1alpha, Puck, temp 1.0, ThinkingLevel.LOW
    const extDefault = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live-extended-thinking' }),
      'de',
      1,
      rec.callbacks,
      { createGenAI: makeGenAIFactory() }
    );
    await extDefault.close();

    expect(captured[1]?.clientOpts.httpOptions?.apiVersion).toBe('v1alpha');
    expect(captured[1]?.model).toBe('gemini-3.8-live-extended-thinking');
    expect(
      captured[1]?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName
    ).toBe('Puck');
    expect(captured[1]?.config.temperature).toBe(1.0);
    expect(captured[1]?.config.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.LOW);

    // 3. Explicit overrides (including voiceTemperature: 0 and explicit liveApiVersion)
    const explicitOverride = await connectVoice(
      makeConfig({
        liveModel: 'gemini-3.8-live',
        voiceName: 'Aoede',
        voiceTemperature: 0,
        liveApiVersion: 'v1alpha',
      }),
      'fr',
      1,
      rec.callbacks,
      { createGenAI: makeGenAIFactory() }
    );
    await explicitOverride.close();

    expect(captured[2]?.clientOpts.httpOptions?.apiVersion).toBe('v1alpha');
    expect(
      captured[2]?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName
    ).toBe('Aoede');
    expect(captured[2]?.config.temperature).toBe(0);

    // 4. Out-of-range temperature and unsafe voiceName fall back to literal Puck and 1.0
    const fallbackConn = await connectVoice(
      makeConfig({
        liveModel: 'gemini-3.8-live-extended-thinking',
        voiceName: 'bad\nvoice!',
        voiceTemperature: 9.5,
        liveApiVersion: 'v1beta',
      }),
      'en',
      1,
      rec.callbacks,
      { createGenAI: makeGenAIFactory() }
    );
    await fallbackConn.close();

    expect(captured[3]?.clientOpts.httpOptions?.apiVersion).toBe('v1beta');
    expect(
      captured[3]?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName
    ).toBe('Puck');
    expect(captured[3]?.config.temperature).toBe(1.0);
  });

  it('correlates real call IDs, schedules WHEN_IDLE on regular Live, omits scheduling on extended-thinking, and stamps speakable sourceIds across pre-tool filler utterances', async () => {
    const regularHarness = createHarnessCallbacks();
    const regularResponses: LiveSendToolResponseParameters[] = [];
    let regularWire!: LiveCallbacks;

    const regConn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      3,
      regularHarness.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          regularWire = params.callbacks;
          // Intentionally omit onopen() to match dummy SDK wire in integration tests
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => regularResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    // Model begins filler utterance and issues real tool call while filler is still active
    regularWire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(80, 1)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: { text: 'Let me check that.', finished: false },
        },
      })
    );

    regularWire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            {
              id: 'real-call-42',
              name: 'get_house_context',
              args: { query: '  Where\n  are\tthe spare blankets?  ' },
            },
          ],
        },
      })
    );

    expect(regularHarness.contextRequests).toEqual([
      { id: 'real-call-42', query: 'Where are the spare blankets?' },
    ]);

    // Application provides result while filler utterance is still finishing
    regConn.provideContext?.('real-call-42', {
      status: 'ok',
      retryable: false,
      message: 'Approved house guide match.',
      sources: [
        makeSource({ id: 'pub-blankets', excerpt: 'Spare blankets are in the bedroom wardrobe.' }),
        makeSource({
          id: 'priv-lockbox',
          excerpt: 'PRIVATE_LOCKBOX_CODE_9999',
          maySpeak: false,
        }),
      ],
    });

    expect(regularResponses).toHaveLength(1);
    const regFnResp = Array.isArray(regularResponses[0]?.functionResponses)
      ? regularResponses[0]?.functionResponses[0]
      : regularResponses[0]?.functionResponses;
    expect(regFnResp).toMatchObject({
      id: 'real-call-42',
      name: 'get_house_context',
      scheduling: FunctionResponseScheduling.WHEN_IDLE,
      response: {
        status: 'ok',
        retryable: false,
        message: 'Approved house guide match.',
        sources: [
          {
            id: 'pub-blankets',
            title: 'Synthetic House Guide',
            page: 2,
            kind: 'house',
            excerpt: 'Spare blankets are in the bedroom wardrobe.',
          },
        ],
      },
    });
    expect(JSON.stringify(regularResponses)).not.toContain('PRIVATE_LOCKBOX_CODE_9999');

    // Filler utterance finishes (turnComplete: true), then model speaks grounded post-tool answer
    regularWire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          outputTranscription: { text: ' just a moment.', finished: true },
          turnComplete: true,
        },
      })
    );
    regularWire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(80, 2)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: {
            text: 'The spare blankets are in the bedroom wardrobe.',
            finished: true,
          },
          turnComplete: true,
        },
      })
    );

    expect(regularHarness.audios).toHaveLength(2);
    const finalTranscript = regularHarness.transcripts.at(-1);
    expect(finalTranscript).toMatchObject({
      role: 'arbio-station',
      kind: 'assistant',
      text: 'The spare blankets are in the bedroom wardrobe.',
      sourceIds: ['pub-blankets'],
      final: true,
    });
    await regConn.close();

    // Extended-thinking omits explicit scheduling
    const extHarness = createHarnessCallbacks();
    const extResponses: LiveSendToolResponseParameters[] = [];
    let extWire!: LiveCallbacks;

    const extConn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live-extended-thinking' }),
      'en',
      1,
      extHarness.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          extWire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => extResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    extWire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [{ id: 'ext-call-7', name: 'get_house_context', args: { query: 'wifi' } }],
        },
      })
    );
    extConn.provideContext?.('ext-call-7', {
      status: 'not_found',
      retryable: false,
      message: 'No Wi-Fi entry approved.',
      sources: [],
    });

    expect(extResponses).toHaveLength(1);
    const extFnResp = Array.isArray(extResponses[0]?.functionResponses)
      ? extResponses[0]?.functionResponses[0]
      : extResponses[0]?.functionResponses;
    expect(extFnResp).toMatchObject({
      id: 'ext-call-7',
      name: 'get_house_context',
      response: {
        status: 'not_found',
        retryable: false,
        message: 'No Wi-Fi entry approved.',
        sources: [],
      },
    });
    expect(extFnResp).not.toHaveProperty('scheduling');
    await extConn.close();
  });

  it('forwards correlated cancellations via onContextCancelled once and prevents cancelled delivery', async () => {
    const h = createHarnessCallbacks();
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig(),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'c-cancel', name: 'get_house_context', args: { query: 'heating' } },
            { id: 'c-keep', name: 'get_house_context', args: { query: 'blankets' } },
          ],
        },
      })
    );

    // Includes duplicate ID, unknown ID, and malformed IDs
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCallCancellation: {
          ids: ['c-cancel', 'c-cancel', 'never-issued', '', 'bad\nid'],
        },
      })
    );
    // Repeat cancellation frame must not re-emit onContextCancelled
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCallCancellation: { ids: ['c-cancel'] },
      })
    );

    expect(h.cancelledBatches).toEqual([['c-cancel']]);

    // Cancelled lookup cannot deliver later
    conn.provideContext?.('c-cancel', {
      status: 'ok',
      retryable: false,
      message: 'Late cancelled result',
      sources: [makeSource()],
    });
    expect(toolResponses).toHaveLength(0);

    // Uncancelled sibling lookup still delivers
    conn.provideContext?.('c-keep', {
      status: 'ok',
      retryable: false,
      message: 'Active result',
      sources: [makeSource()],
    });
    expect(toolResponses).toHaveLength(1);
    expect(JSON.stringify(toolResponses[0])).toContain('c-keep');
    expect(JSON.stringify(toolResponses)).not.toContain('c-cancel');

    await conn.close();
  });

  it('enforces printable-ASCII call IDs, answers invalid/over-limit real IDs with terminal non-retryable errors without repository work, and bounds provideContext payloads', async () => {
    const h = createHarnessCallbacks();
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig(),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    const responseForId = (id: string) =>
      toolResponses
        .flatMap((entry) =>
          Array.isArray(entry.functionResponses)
            ? entry.functionResponses
            : [entry.functionResponses]
        )
        .find((fn) => fn?.id === id);

    // 1a. Unusable call IDs (missing, blank, control chars, internal spaces, non-ASCII) are ignored without fabricating IDs
    wire.onmessage({
      toolCall: {
        functionCalls: [
          { name: 'get_house_context', args: { query: 'missing id' } },
          { id: '   ', name: 'get_house_context', args: { query: 'blank id' } },
          { id: 'bad\u0000id', name: 'get_house_context', args: { query: 'control char id' } },
          { id: 'id with space', name: 'get_house_context', args: { query: 'space id' } },
          { id: 'id-ümlaut', name: 'get_house_context', args: { query: 'non-ascii id' } },
        ],
      },
    } as unknown as LiveServerMessage);

    expect(h.contextRequests).toHaveLength(0);
    expect(toolResponses).toHaveLength(0);

    // 1b. Usable real call IDs with unknown tool name or invalid/empty args get immediate terminal
    //     non-retryable error responses WITHOUT invoking onContextRequest (zero repository work).
    wire.onmessage({
      toolCall: {
        functionCalls: [
          { id: 'wrong-tool-1', name: 'unlock_front_door', args: { query: 'door' } },
          { id: 'bad-args-1', name: 'get_house_context', args: { query: '   ' } },
          { id: 'bad-args-2', name: 'get_house_context', args: { query: 123 } },
          {
            id: 'bad-args-3',
            name: 'get_house_context',
            args: { query: 'wifi', injectedExtra: true },
          },
          { id: 'bad-args-4', name: 'get_house_context' },
        ],
      },
    } as unknown as LiveServerMessage);

    expect(h.contextRequests).toHaveLength(0);
    expect(toolResponses).toHaveLength(5);
    for (const id of ['wrong-tool-1', 'bad-args-1', 'bad-args-2', 'bad-args-3', 'bad-args-4']) {
      expect(responseForId(id)).toMatchObject({
        id,
        scheduling: FunctionResponseScheduling.WHEN_IDLE,
        response: {
          status: 'error',
          retryable: false,
          sources: [],
        },
      });
    }

    // 2. Duplicate call IDs and overlong query bounding
    const longQuery = `   ${'q'.repeat(MAX_CONTEXT_QUERY_LENGTH + 250)}   `;
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'dup-call-1', name: 'get_house_context', args: { query: longQuery } },
            { id: 'dup-call-1', name: 'get_house_context', args: { query: 'second attempt' } },
          ],
        },
      })
    );

    expect(h.contextRequests).toHaveLength(1);
    expect(h.contextRequests[0]?.id).toBe('dup-call-1');
    expect(h.contextRequests[0]?.query.length).toBe(MAX_CONTEXT_QUERY_LENGTH);

    // Validate provideContext: unknown ID is ignored; malformed result for active real ID sends terminal error
    conn.provideContext?.('unknown-id', {
      status: 'ok',
      retryable: false,
      message: 'nope',
      sources: [makeSource()],
    });
    expect(toolResponses).toHaveLength(5);

    conn.provideContext?.('dup-call-1', {
      status: 'error',
      retryable: true as unknown as false,
      message: 'invalid retryable',
      sources: [],
    });
    expect(h.errors.some((e) => e.code === 'VOICE_INVALID_CONTEXT_RESULT')).toBe(true);
    expect(responseForId('dup-call-1')).toMatchObject({
      id: 'dup-call-1',
      name: 'get_house_context',
      response: { status: 'error', retryable: false, sources: [] },
    });

    // Replaying dup-call-1 from provider is rejected as an already-seen ID
    const countAfterDup = toolResponses.length;
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [{ id: 'dup-call-1', name: 'get_house_context', args: { query: 'replay' } }],
        },
      })
    );
    expect(h.contextRequests).toHaveLength(1);
    expect(toolResponses).toHaveLength(countAfterDup);

    // 3. Bounded concurrency (MAX_CONCURRENT_CONTEXT_REQUESTS = 4): overflow IDs conc-5 & conc-6
    //    get immediate terminal error responses with zero repository work
    for (let i = 1; i <= MAX_CONCURRENT_CONTEXT_REQUESTS + 2; i++) {
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: {
            functionCalls: [
              { id: `conc-${i}`, name: 'get_house_context', args: { query: `fact ${i}` } },
            ],
          },
        })
      );
    }
    expect(h.contextRequests).toHaveLength(1 + MAX_CONCURRENT_CONTEXT_REQUESTS);
    expect(responseForId('conc-5')).toMatchObject({
      id: 'conc-5',
      response: { status: 'error', retryable: false, sources: [] },
    });
    expect(responseForId('conc-6')).toMatchObject({
      id: 'conc-6',
      response: { status: 'error', retryable: false, sources: [] },
    });

    // Completing conc-1 bounds source count/lengths, scrubs keys from message, and frees 1 slot;
    // duplicate completion for conc-1 is ignored.
    const manySources = Array.from({ length: 10 }, (_, idx) =>
      makeSource({
        id: `src-${idx}`,
        title: `Title ${'T'.repeat(MAX_CONTEXT_TITLE_LENGTH + 50)}`,
        excerpt: `Excerpt ${'E'.repeat(MAX_CONTEXT_EXCERPT_LENGTH + 120)}`,
      })
    );
    conn.provideContext?.('conc-1', {
      status: 'ok',
      retryable: false,
      message: `Note ${DUMMY_GOOGLE_KEY} ${'M'.repeat(MAX_CONTEXT_MESSAGE_LENGTH + 80)}`,
      sources: manySources,
    });
    const afterConc1Count = toolResponses.length;
    conn.provideContext?.('conc-1', {
      status: 'ok',
      retryable: false,
      message: 'duplicate completion',
      sources: [makeSource()],
    });
    expect(toolResponses).toHaveLength(afterConc1Count);

    const conc1Resp = responseForId('conc-1') as Record<string, unknown>;
    const payload = conc1Resp['response'] as {
      status: string;
      retryable: boolean;
      message: string;
      sources: Array<{ id: string; title: string; excerpt: string }>;
    };
    expect(payload.sources).toHaveLength(MAX_CONTEXT_SOURCES);
    expect(payload.sources[0]!.title.length).toBeLessThanOrEqual(MAX_CONTEXT_TITLE_LENGTH);
    expect(payload.sources[0]!.excerpt.length).toBeLessThanOrEqual(MAX_CONTEXT_EXCERPT_LENGTH);
    expect(payload.message.length).toBeLessThanOrEqual(MAX_CONTEXT_MESSAGE_LENGTH);
    expect(payload.message).not.toContain(DUMMY_GOOGLE_KEY);

    // Downgrades status:'ok' with only non-speakable sources to not_found with empty sources
    conn.provideContext?.('conc-2', {
      status: 'ok',
      retryable: false,
      message: 'Contains private reference',
      sources: [makeSource({ id: 'priv-only', excerpt: 'STAFF_ONLY_SECRET', maySpeak: false })],
    });
    const conc2Serialized = JSON.stringify(responseForId('conc-2'));
    expect(conc2Serialized).toContain('"status":"not_found"');
    expect(conc2Serialized).not.toContain('STAFF_ONLY_SECRET');
    expect(conc2Serialized).not.toContain('Contains private reference');

    // Drain remaining active slots and verify session cap (MAX_CONTEXT_QUERIES_PER_SESSION):
    // calls beyond the session cap still get immediate terminal non-retryable error responses
    conn.provideContext?.('conc-3', {
      status: 'not_found',
      retryable: false,
      message: 'None',
      sources: [],
    });
    conn.provideContext?.('conc-4', {
      status: 'not_found',
      retryable: false,
      message: 'None',
      sources: [],
    });

    for (let i = 1; i <= MAX_CONTEXT_QUERIES_PER_SESSION + 5; i++) {
      const id = `cap-${i}`;
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: { functionCalls: [{ id, name: 'get_house_context', args: { query: 'cap' } }] },
        })
      );
      conn.provideContext?.(id, {
        status: 'not_found',
        retryable: false,
        message: 'None',
        sources: [],
      });
    }
    expect(h.contextRequests.length).toBe(MAX_CONTEXT_QUERIES_PER_SESSION);
    expect(responseForId(`cap-${MAX_CONTEXT_QUERIES_PER_SESSION + 5}`)).toMatchObject({
      id: `cap-${MAX_CONTEXT_QUERIES_PER_SESSION + 5}`,
      response: { status: 'error', retryable: false, sources: [] },
    });

    await conn.close();
  });

  it('drops late tool results after interrupt(), serverContent.interrupted, socket onclose, or close(), while allowing fresh turns after interrupt', async () => {
    const h = createHarnessCallbacks();
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig(),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    const okResult: VoiceContextResult = {
      status: 'ok',
      retryable: false,
      message: 'Found',
      sources: [makeSource()],
    };

    // 1. Late result after participant Stop / conn.interrupt()
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [{ id: 'stale-stop-1', name: 'get_house_context', args: { query: 'a' } }],
        },
      })
    );
    conn.interrupt();
    conn.provideContext?.('stale-stop-1', okResult);
    expect(toolResponses).toHaveLength(0);

    // 2. Genuine new user turn after Stop lifts suppression so fresh lookup succeeds;
    //    then barge-in invalidates concurrent lookup
    conn.sendText('New guest question after stop.');
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'fresh-after-stop', name: 'get_house_context', args: { query: 'b' } },
            { id: 'stale-barge-2', name: 'get_house_context', args: { query: 'c' } },
          ],
        },
      })
    );
    conn.provideContext?.('fresh-after-stop', okResult);
    expect(toolResponses).toHaveLength(1);

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: { interrupted: true },
      })
    );
    // Cancellation arriving right after barge-in still notifies once
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCallCancellation: { ids: ['stale-barge-2'] },
      })
    );
    expect(h.cancelledBatches).toContainEqual(['stale-barge-2']);
    conn.provideContext?.('stale-barge-2', okResult);
    expect(toolResponses).toHaveLength(1);

    // 3. Late result after close()
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [{ id: 'stale-close-3', name: 'get_house_context', args: { query: 'd' } }],
        },
      })
    );
    await conn.close();
    conn.provideContext?.('stale-close-3', okResult);
    expect(toolResponses).toHaveLength(1);

    // 4. Late result after unexpected WebSocket onclose
    let wire2!: LiveCallbacks;
    const conn2 = await connectVoice(
      makeConfig(),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire2 = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );
    wire2.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [{ id: 'stale-ws-close', name: 'get_house_context', args: { query: 'e' } }],
        },
      })
    );
    wire2.onclose?.(closeEvent({ code: 1006, reason: 'network drop' }));
    conn2.provideContext?.('stale-ws-close', okResult);
    expect(toolResponses).toHaveLength(1);
    await conn2.close();
  });

  it('handles Extended Thinking IN_PROGRESS utterance boundary -> tool call/response -> final audio + IDLE across both status placements while filtering thought parts', async () => {
    const h = createHarnessCallbacks();
    const clientSent: LiveSendClientContentParameters[] = [];
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live-extended-thinking' }),
      'en',
      2,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: (p) => clientSent.push(p),
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    // --- Interaction 1: serverContent.interactionStatus placement ---
    // Intermediate acknowledgment utterance completes with turnComplete: true + IN_PROGRESS
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              { text: 'HIDDEN_THOUGHT_STEP_1', thought: true },
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(120, 10)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: {
            text: 'Let me check the apartment guide for you.',
            finished: true,
          },
          turnComplete: true,
          interactionStatus: InteractionStatus.IN_PROGRESS,
        },
      })
    );

    expect(h.audios).toHaveLength(1);
    expect(h.transcripts).toHaveLength(1);
    expect(h.transcripts[0]).toMatchObject({
      text: 'Let me check the apartment guide for you.',
      final: true,
    });

    // Background coaching arriving between IN_PROGRESS utterance and IDLE MUST NOT send clientContent mid-interaction
    conn.guide(
      makeGuidance({
        id: 'g-during-thinking-clarify',
        modeEpoch: 2,
        action: 'clarify',
        text: 'Ask which room needs blankets.',
        sourceIds: [],
      })
    );
    conn.guide(
      makeGuidance({
        id: 'g-during-thinking-fact',
        modeEpoch: 2,
        action: 'answer',
        text: 'Extra pillows are also in the hallway closet.',
        sourceIds: ['house-pillows'],
      })
    );
    expect(clientSent).toHaveLength(0);

    // Tool call arrives between IN_PROGRESS utterance and final answer (root-level interactionStatus)
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'ext-between-1', name: 'get_house_context', args: { query: 'spare blankets' } },
          ],
        },
        interactionStatus: 'IN_PROGRESS',
      })
    );
    expect(h.contextRequests).toEqual([{ id: 'ext-between-1', query: 'spare blankets' }]);

    conn.provideContext?.('ext-between-1', {
      status: 'ok',
      retryable: false,
      message: 'Found blanket location.',
      sources: [makeSource({ id: 'src-wardrobe' })],
    });
    expect(toolResponses).toHaveLength(1);

    // Final spoken answer + serverContent.interactionStatus = IDLE completes the extended interaction
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              { text: 'HIDDEN_THOUGHT_STEP_2', thought: true },
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(120, 20)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: {
            text: 'Spare blankets are in the bedroom wardrobe.',
            finished: true,
          },
          turnComplete: true,
          interactionStatus: InteractionStatus.IDLE,
        },
      })
    );

    expect(h.audios).toHaveLength(2);
    expect(
      h.transcripts.some(
        (t) =>
          t.text.includes('HIDDEN_THOUGHT_STEP_1') || t.text.includes('HIDDEN_THOUGHT_STEP_2')
      )
    ).toBe(false);
    expect(h.transcripts.at(-1)).toMatchObject({
      text: 'Spare blankets are in the bedroom wardrobe.',
      sourceIds: ['src-wardrobe'],
      final: true,
    });

    // After IDLE: deferred clarify was dropped (answer already delivered), while grounded fact flushed with turnComplete:false
    expect(clientSent).toHaveLength(1);
    expect(clientSent[0]?.turnComplete).toBe(false);
    expect(JSON.stringify(clientSent[0])).toContain('hallway closet');
    expect(JSON.stringify(clientSent[0])).not.toContain('Ask which room needs blankets');

    // --- Interaction 2: root-level interactionStatus placement + Stop during IN_PROGRESS pause ---
    conn.sendText('What about the heating instructions?');
    expect(clientSent).toHaveLength(2);
    expect(clientSent[1]?.turnComplete).toBe(true);

    // Utterance 1 with root-level interactionStatus: 'IN_PROGRESS' + unresolved tool call
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(100, 30)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          turnComplete: true,
        },
        toolCall: {
          functionCalls: [
            { id: 'ext-orphan-2', name: 'get_house_context', args: { query: 'heating' } },
          ],
        },
        interactionStatus: 'IN_PROGRESS',
      })
    );
    expect(h.audios).toHaveLength(3);

    // Guest presses Stop during the IN_PROGRESS thinking pause (after utterance 1's turnComplete!)
    conn.interrupt();
    conn.provideContext?.('ext-orphan-2', {
      status: 'ok',
      retryable: false,
      message: 'Should be dropped after interrupt',
      sources: [makeSource()],
    });
    expect(toolResponses).toHaveLength(1);

    // Second utterance of the interrupted extended interaction is still suppressed until IDLE
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(100, 40)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
        },
      })
    );
    expect(h.audios).toHaveLength(3);

    // Standalone root-level IDLE finishes the interaction and lifts suppression for subsequent turns
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        interactionStatus: 'IDLE',
      })
    );

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(100, 50)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          turnComplete: true,
        },
        interactionStatus: 'IDLE',
      })
    );
    expect(h.audios).toHaveLength(4);

    // Also verify an uncompleted dispatched tool call left over when terminal IDLE arrives:
    // 1) notifies core once via onContextCancelled (excluding non-dispatched invalid calls),
    // 2) does not duplicate on a later toolCallCancellation for the same ID, and
    // 3) drops late provideContext without sending toolResponse or creating false source provenance.
    wire.onmessage({
      toolCall: {
        functionCalls: [
          { id: 'ext-late-after-idle', name: 'get_house_context', args: { query: 'patio' } },
          { id: 'ext-invalid-never-dispatched', name: 'get_house_context', args: { query: '   ' } },
        ],
      },
      interactionStatus: 'IN_PROGRESS',
    } as unknown as LiveServerMessage);
    const toolCountBeforeTerminalIdle = toolResponses.length;

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IDLE },
      })
    );
    expect(h.cancelledBatches).toEqual([['ext-late-after-idle']]);

    // Trailing server cancellation for the already-retired ID must not fire a duplicate callback
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCallCancellation: { ids: ['ext-late-after-idle'] },
      })
    );
    expect(h.cancelledBatches).toEqual([['ext-late-after-idle']]);

    conn.provideContext?.('ext-late-after-idle', {
      status: 'ok',
      retryable: false,
      message: 'Too late — interaction already IDLE',
      sources: [makeSource({ id: 'stale-idle-source' })],
    });
    expect(toolResponses).toHaveLength(toolCountBeforeTerminalIdle);

    // Subsequent assistant turn must NOT carry stale-idle-source provenance
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(100, 60)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: { text: 'Fresh follow-up answer.', finished: true },
          turnComplete: true,
          interactionStatus: InteractionStatus.IDLE,
        },
      })
    );
    expect(h.transcripts.at(-1)).toMatchObject({
      text: 'Fresh follow-up answer.',
      sourceIds: [],
      final: true,
    });

    await conn.close();
  });

  it('prevents unsolicited turns, faked tool responses, and semantic duplicates in background guide()', async () => {
    const h = createHarnessCallbacks();
    const clientSent: LiveSendClientContentParameters[] = [];
    const toolResponses: LiveSendToolResponseParameters[] = [];

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async () => ({
          sendRealtimeInput: () => undefined,
          sendClientContent: (p) => clientSent.push(p),
          sendToolResponse: (res) => toolResponses.push(res),
          close: () => undefined,
        }),
      }
    );

    // Ignored: wrong epoch, wait action, discarded status, blank text
    conn.guide(makeGuidance({ id: 'g-epoch', modeEpoch: 99 }));
    conn.guide(makeGuidance({ id: 'g-wait', action: 'wait' }));
    conn.guide(makeGuidance({ id: 'g-disc', status: 'discarded' }));
    conn.guide(makeGuidance({ id: 'g-empty', text: '   ' }));
    expect(clientSent).toHaveLength(0);

    // Valid background guidance uses turnComplete:false and never fakes sendToolResponse
    conn.guide(
      makeGuidance({
        id: 'g-1',
        action: 'answer',
        text: 'Quiet hours begin at 22:00.',
        sourceIds: ['house-p1'],
      })
    );
    expect(clientSent).toHaveLength(1);
    expect(clientSent[0]?.turnComplete).toBe(false);
    expect(toolResponses).toHaveLength(0);

    // Duplicate ID, whitespace/case variant, and same normalized text with reordered/different sourceIds are suppressed
    conn.guide(
      makeGuidance({
        id: 'g-1',
        action: 'answer',
        text: 'Different text same ID',
        sourceIds: ['house-p1'],
      })
    );
    conn.guide(
      makeGuidance({
        id: 'g-2',
        action: 'answer',
        text: '  QUIET   hours\nbegin at 22:00. ',
        sourceIds: ['house-p2', 'house-p1'],
      })
    );
    expect(clientSent).toHaveLength(1);

    await conn.close();
  });

  it('surfaces unexpected provider onclose as failed + VOICE_DISCONNECTED while keeping deliberate close() clean', async () => {
    // 1. Unexpected remote socket close -> failed health + VOICE_DISCONNECTED
    const unexpected = createHarnessCallbacks();
    let unexpectedWire!: LiveCallbacks;
    const conn1 = await connectVoice(makeConfig(), 'en', 1, unexpected.callbacks, {
      connectLiveSession: async (params) => {
        unexpectedWire = params.callbacks;
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: () => undefined,
          close: () => undefined,
        };
      },
    });

    unexpectedWire.onclose?.(closeEvent({ code: 1006, reason: '' }));
    expect(unexpected.healths.some((u) => u.state === 'failed')).toBe(true);
    expect(unexpected.errors.map((e) => e.code)).toContain('VOICE_DISCONNECTED');
    await conn1.close();

    // 2. Deliberate local close() whose underlying transport synchronously fires onclose -> never misreports failed/VOICE_DISCONNECTED
    const deliberate = createHarnessCallbacks();
    let deliberateWire!: LiveCallbacks;
    const conn2 = await connectVoice(makeConfig(), 'en', 1, deliberate.callbacks, {
      connectLiveSession: async (params) => {
        deliberateWire = params.callbacks;
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: () => undefined,
          close: () => {
            deliberateWire.onclose?.(closeEvent({ code: 1000, reason: 'client close' }));
          },
        };
      },
    });

    await conn2.close();
    expect(deliberate.healths.some((u) => u.state === 'failed')).toBe(false);
    expect(deliberate.errors).toHaveLength(0);
    expect(deliberate.healths.at(-1)?.state).toBe('ready');
  });

  it('honors Stop before the first reply chunk despite continuing silent microphone frames and elapsed time, then recovers on a genuine new turn', async () => {
    vi.useFakeTimers();
    const h = createHarnessCallbacks();
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      0,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => undefined,
          };
        },
      }
    );

    const emitAudioChunk = () => {
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 5)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
          },
        })
      );
    };

    try {
      conn.sendText('Please explain the house information.');
      conn.interrupt();

      // Continuing silent microphone frames and first reply chunk + toolCall in stopped generation remain suppressed
      conn.sendAudio({
        participantId: 'guest',
        role: 'guest',
        modeEpoch: 0,
        sampleRate: 16000,
        sequence: 0,
        pcm: new Uint8Array(320),
      });
      emitAudioChunk();
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: {
            functionCalls: [
              { id: 'stopped-gen-call', name: 'get_house_context', args: { query: 'house' } },
            ],
          },
        })
      );
      expect(h.audios).toHaveLength(0);
      expect(h.contextRequests).toHaveLength(0);

      // Elapsed time > 6s + continuing silent microphone frames still must not lift suppression
      await vi.advanceTimersByTimeAsync(6_000);
      conn.sendAudio({
        participantId: 'guest',
        role: 'guest',
        modeEpoch: 0,
        sampleRate: 16000,
        sequence: 1,
        pcm: new Uint8Array(320),
      });
      emitAudioChunk();
      expect(h.audios).toHaveLength(0);

      // Explicit new guest question starts a fresh turn; audio and tool calls work again
      conn.sendText('A new guest question.');
      emitAudioChunk();
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: {
            functionCalls: [
              { id: 'recovered-call', name: 'get_house_context', args: { query: 'blankets' } },
            ],
          },
        })
      );
      conn.provideContext?.('recovered-call', {
        status: 'ok',
        retryable: false,
        message: 'Found',
        sources: [makeSource()],
      });

      expect(h.audios).toHaveLength(1);
      expect(h.contextRequests).toEqual([{ id: 'recovered-call', query: 'blankets' }]);
      expect(toolResponses).toHaveLength(1);

      // Empty turnComplete after tool response before spoken answer must NOT drop sourceIds linkage
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { turnComplete: true },
        })
      );
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 9)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
            outputTranscription: { text: 'The blankets are in the bedroom wardrobe.' },
          },
        })
      );
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { turnComplete: true },
        })
      );
      expect(h.transcripts.at(-1)).toMatchObject({
        role: 'arbio-station',
        kind: 'assistant',
        text: 'The blankets are in the bedroom wardrobe.',
        sourceIds: ['approved-blankets'],
        final: true,
      });
    } finally {
      await conn.close();
      vi.useRealTimers();
    }
  });

  it('never clears post-Stop suppression on bare regular-Live turnComplete (including empty post-tool turnComplete) or late inputTranscription, recovering only on interrupted, terminal IDLE, or sendText', async () => {
    let clock = 10_000;
    const h = createHarnessCallbacks();
    let closedUnderlying = 0;
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      0,
      h.withContextCallbacks(),
      {
        now: () => clock,
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: () => undefined,
            close: () => {
              closedUnderlying += 1;
            },
          };
        },
      }
    );

    try {
      // 1. Real regular-Live ordering: tool call -> tool response -> guest presses Stop ->
      //    empty post-tool serverContent.turnComplete -> stopped spoken answer -> final bare turnComplete.
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: {
            functionCalls: [
              { id: 'pre-stop-tool-1', name: 'get_house_context', args: { query: 'blankets' } },
            ],
          },
        })
      );
      conn.provideContext?.('pre-stop-tool-1', {
        status: 'ok',
        retryable: false,
        message: 'Found',
        sources: [makeSource()],
      });

      // Guest presses Stop before the post-tool answer starts speaking
      conn.interrupt();

      // Empty post-tool bare turnComplete MUST NOT clear suppression!
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { turnComplete: true },
        })
      );
      expect(closedUnderlying).toBe(0);
      expect(h.healths.some((u) => u.state === 'failed')).toBe(false);
      const degradedCountAfterFirstBareTurn = h.healths.filter(
        (u) => u.state === 'degraded'
      ).length;
      expect(degradedCountAfterFirstBareTurn).toBe(1);

      // >1s later (2,500ms), late inputTranscription + silent mic frames + stopped spoken answer + final bare turnComplete
      clock += 2_500;
      conn.sendAudio({
        participantId: 'guest',
        role: 'guest',
        modeEpoch: 0,
        sampleRate: 16000,
        sequence: 0,
        pcm: new Uint8Array(320),
      });
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            inputTranscription: {
              text: 'Please explain all the apartment rules.',
              finished: true,
            },
          },
        })
      );
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 12)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
            outputTranscription: {
              text: 'STOPPED_POST_TOOL_ANSWER_MUST_NOT_PLAY',
              finished: true,
            },
            turnComplete: true,
          },
          toolCall: {
            functionCalls: [
              { id: 'stopped-voice-call', name: 'get_house_context', args: { query: 'rules' } },
            ],
          },
        })
      );

      expect(h.audios).toHaveLength(0);
      expect(h.contextRequests).toHaveLength(1); // Only pre-stop-tool-1; stopped-voice-call was ignored
      expect(
        h.transcripts.some((t) => t.text.includes('STOPPED_POST_TOOL_ANSWER_MUST_NOT_PLAY'))
      ).toBe(false);
      // Bounded health reporting: second bare turnComplete in same suppression window does not spam duplicate degraded events
      expect(h.healths.filter((u) => u.state === 'degraded')).toHaveLength(1);

      // 2. Correlated server barge-in (serverContent.interrupted) clears suppression and restores active health
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { interrupted: true },
        })
      );
      expect(h.healths.at(-1)?.state).toBe('active');

      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 14)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
            outputTranscription: {
              text: 'Extra towels are in the bathroom cabinet.',
              finished: true,
            },
            turnComplete: true,
          },
        })
      );
      expect(h.audios).toHaveLength(1);

      // 3. Explicit terminal interactionStatus IDLE also clears post-Stop suppression when provided by protocol
      conn.interrupt();
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { turnComplete: true },
        })
      );
      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 15)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
          },
        })
      );
      expect(h.audios).toHaveLength(1); // Still suppressed across bare turnComplete!

      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IDLE },
        })
      );
      expect(h.healths.at(-1)?.state).toBe('active');

      wire.onmessage(
        Object.assign(new LiveServerMessage(), {
          serverContent: {
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    data: pcmToBase64(makePcm16(160, 16)),
                    mimeType: 'audio/pcm;rate=24000',
                  },
                },
              ],
            },
            outputTranscription: { text: 'Recovered after terminal IDLE.', finished: true },
            turnComplete: true,
          },
        })
      );
      expect(h.audios).toHaveLength(2);
    } finally {
      await conn.close();
    }
  });

  it('terminally rejects all excess valid IDs beyond 16 within an admitted tool message and fails closed in O(1) on oversized hostile tool batches', async () => {
    const h = createHarnessCallbacks();
    const toolResponses: LiveSendToolResponseParameters[] = [];
    let closedUnderlying = 0;
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (res) => toolResponses.push(res),
            close: () => {
              closedUnderlying += 1;
            },
          };
        },
      }
    );

    const responseForId = (id: string) =>
      toolResponses
        .flatMap((entry) =>
          Array.isArray(entry.functionResponses)
            ? entry.functionResponses
            : [entry.functionResponses]
        )
        .find((fn) => fn?.id === id);

    // 1. Admitted wire message with 24 valid calls (>16, <= MAX_TOOL_CALLS_PER_WIRE_MESSAGE):
    //    first MAX_CALLS_PER_TOOL_MESSAGE (4) start lookups; ALL 20 excess IDs (5..24, including 17..24)
    //    get immediate terminal non-retryable errors with zero repository work (none silently hang).
    const admittedBatchCount = 24;
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: Array.from({ length: admittedBatchCount }, (_, idx) => ({
            id: `batch-${idx + 1}`,
            name: 'get_house_context',
            args: { query: `item ${idx + 1}` },
          })),
        },
      })
    );

    expect(h.contextRequests).toHaveLength(MAX_CALLS_PER_TOOL_MESSAGE);
    expect(toolResponses).toHaveLength(admittedBatchCount - MAX_CALLS_PER_TOOL_MESSAGE);
    for (let i = MAX_CALLS_PER_TOOL_MESSAGE + 1; i <= admittedBatchCount; i++) {
      expect(responseForId(`batch-${i}`)).toMatchObject({
        id: `batch-${i}`,
        name: 'get_house_context',
        scheduling: FunctionResponseScheduling.WHEN_IDLE,
        response: { status: 'error', retryable: false, sources: [] },
      });
    }

    // 2. Hostile oversized wire batch (> MAX_TOOL_CALLS_PER_WIRE_MESSAGE) fails closed in O(1)
    //    without dispatching lookups or keeping a wedged session alive
    const requestsBeforeHostile = h.contextRequests.length;
    const responsesBeforeHostile = toolResponses.length;
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: Array.from(
            { length: MAX_TOOL_CALLS_PER_WIRE_MESSAGE + 10 },
            (_, idx) => ({
              id: `hostile-${idx + 1}`,
              name: 'get_house_context',
              args: { query: 'flood' },
            })
          ),
        },
      })
    );

    expect(h.contextRequests).toHaveLength(requestsBeforeHostile);
    expect(toolResponses).toHaveLength(responsesBeforeHostile);
    expect(h.healths.some((u) => u.state === 'failed')).toBe(true);
    expect(h.errors.some((e) => e.code === 'VOICE_TOOL_MESSAGE_OVERFLOW')).toBe(true);
    expect(closedUnderlying).toBeGreaterThanOrEqual(1);

    await conn.close();
  });

  it('does not install false source provenance when sendToolResponse throws, surfacing failure cleanly', async () => {
    const h = createHarnessCallbacks();
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      1,
      h.withContextCallbacks(),
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: () => {
              throw new Error(`Socket write failed with key=${DUMMY_GOOGLE_KEY}`);
            },
            close: () => undefined,
          };
        },
      }
    );

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: {
          functionCalls: [
            { id: 'throw-call-1', name: 'get_house_context', args: { query: 'blankets' } },
          ],
        },
      })
    );

    expect(() =>
      conn.provideContext?.('throw-call-1', {
        status: 'ok',
        retryable: false,
        message: 'Approved house guide.',
        sources: [makeSource({ id: 'never-delivered-source' })],
      })
    ).toThrow(/VOICE_TOOL_RESPONSE_FAILED|Socket write failed/);

    expect(h.healths.some((u) => u.state === 'degraded')).toBe(true);
    const errEntry = h.errors.find((e) => e.code === 'VOICE_TOOL_RESPONSE_FAILED');
    expect(errEntry).toBeDefined();
    expect(errEntry?.message).not.toContain(DUMMY_GOOGLE_KEY);

    // Subsequent assistant speech must NOT carry never-delivered-source in sourceIds
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(120, 7)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: {
            text: 'I could not check the house guide right now.',
            finished: true,
          },
          turnComplete: true,
        },
      })
    );

    const assistantItem = h.transcripts.find(
      (t) => t.role === 'arbio-station' && t.kind === 'assistant'
    );
    expect(assistantItem?.sourceIds).toEqual([]);

    await conn.close();
  });

  it('emits outputTranscription before modelTurn audio when both arrive in the same server message, and treats deprecated REQUIRES_ACTION as terminal IDLE across both placements', async () => {
    const eventOrder: Array<'transcript' | 'audio'> = [];
    const clientSent: LiveSendClientContentParameters[] = [];
    let wire!: LiveCallbacks;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live-extended-thinking' }),
      'en',
      1,
      {
        onTranscript: (item) => {
          if (item.role === 'arbio-station' && item.kind === 'assistant') {
            eventOrder.push('transcript');
          }
        },
        onAudio: () => {
          eventOrder.push('audio');
        },
        onHealth: () => undefined,
        onError: () => undefined,
      },
      {
        connectLiveSession: async (params) => {
          wire = params.callbacks;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: (p) => clientSent.push(p),
            close: () => undefined,
          };
        },
      }
    );

    // 1. Same-message modelTurn audio + outputTranscription emits transcript BEFORE audio;
    //    serverContent.interactionStatus = REQUIRES_ACTION completes the extended interaction like IDLE
    conn.guide(
      makeGuidance({
        id: 'g-req-action-1',
        modeEpoch: 1,
        action: 'answer',
        text: 'Seeded before turn.',
      })
    );
    expect(clientSent).toHaveLength(1);

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: pcmToBase64(makePcm16(100, 1)),
                  mimeType: 'audio/pcm;rate=24000',
                },
              },
            ],
          },
          outputTranscription: { text: 'Short answer.', finished: false },
          turnComplete: true,
          interactionStatus: InteractionStatus.IN_PROGRESS,
        },
      })
    );
    // Transcript partial emitted before audio chunk
    expect(eventOrder.slice(0, 2)).toEqual(['transcript', 'audio']);

    // Queue guidance while IN_PROGRESS -> deferred until terminal status
    conn.guide(
      makeGuidance({
        id: 'g-req-action-2',
        modeEpoch: 1,
        action: 'answer',
        text: 'Flush on deprecated REQUIRES_ACTION.',
      })
    );
    expect(clientSent).toHaveLength(1);

    // Deprecated REQUIRES_ACTION on serverContent completes the interaction (flushes deferred guidance)
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: {
          turnComplete: true,
          interactionStatus: InteractionStatus.REQUIRES_ACTION,
        },
      })
    );
    expect(clientSent).toHaveLength(2);

    // 2. Root-level REQUIRES_ACTION placement also completes an IN_PROGRESS extended interaction
    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        serverContent: { turnComplete: true },
        interactionStatus: 'IN_PROGRESS',
      })
    );
    conn.guide(
      makeGuidance({
        id: 'g-req-action-3',
        modeEpoch: 1,
        action: 'answer',
        text: 'Flush on root REQUIRES_ACTION.',
      })
    );
    expect(clientSent).toHaveLength(2);

    wire.onmessage(
      Object.assign(new LiveServerMessage(), {
        interactionStatus: 'REQUIRES_ACTION',
      })
    );
    expect(clientSent).toHaveLength(3);

    await conn.close();
  });
});
