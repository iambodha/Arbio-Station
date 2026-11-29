import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import {
  ProviderError,
  connectVonageAudioStream,
  disconnectVonageAudioStream,
} from '@arbio-station/providers';
import type { ProviderConfig } from '@arbio-station/voice-contracts';
import { createFakeContext, createFakeProviders, DEMO_UNIT } from '../../../packages/core/src/testing/fakes';
import { createArbioStationServer, type ArbioStationServer } from './app';
import { capabilitiesFrom, loadServerConfig, providerConfigFrom } from './config';
import { VonageAudioBridge } from './vonage-audio-bridge';

const ORIGIN = 'http://localhost:5173';
const DUMMY_PEM = [
  '-----BEGIN PRIVATE KEY-----',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7dummyKeyLine1',
  'dummyKeySecretLine29876543210abcdefGHIJKLMNOPQRSTUVWXYZ0123456789',
  '-----END PRIVATE KEY-----',
].join('\n');

const running: ArbioStationServer[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.close();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function makePcmFrame(bytes: number, value = 1234): Buffer {
  const buf = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i += 2) {
    buf.writeInt16LE(value, i);
  }
  return buf;
}

describe('Voice pipeline & Vonage Audio Connector feature flags', () => {
  it('defaults to Gemini Live untouched and supports VOICE_PIPELINE_MODE=gradium / GRADIUM_VOICE_PIPELINE_ENABLED=true', () => {
    const serverCfg = loadServerConfig({});

    // Default: Gemini Live untouched, Audio Connector off
    const defaultCfg = providerConfigFrom({ GOOGLE_API_KEY: 'dummy-google' }, serverCfg, undefined);
    expect(defaultCfg.voicePipeline).toBeUndefined();
    expect(defaultCfg.vonageAudioConnectorEnabled).toBeUndefined();
    expect(capabilitiesFrom(defaultCfg)).toEqual({
      voice: true,
      supervisor: true,
      transcription: false,
      translation: false,
      vonage: false,
    });

    // Gradium pipeline enabled via boolean flag requires both Gradium + Google keys for voice capability
    const gradiumMissingGoogle = providerConfigFrom(
      { GRADIUM_VOICE_PIPELINE_ENABLED: 'true', GRADIUM_API_KEY: 'gd_test_key' },
      serverCfg,
      undefined
    );
    expect(gradiumMissingGoogle.voicePipeline).toBe('gradium');
    expect(capabilitiesFrom(gradiumMissingGoogle).voice).toBe(false);

    const gradiumReady = providerConfigFrom(
      {
        VOICE_PIPELINE_MODE: 'gradium',
        GRADIUM_API_KEY: 'gd_test_key',
        GOOGLE_API_KEY: 'dummy-google',
        GRADIUM_LLM_MODEL: 'gemini-2.5-flash',
        GRADIUM_VOICE_ID: 'vjFyp2BcCyTlUmYb',
        VONAGE_AUDIO_CONNECTOR_ENABLED: 'true',
        VONAGE_AUDIO_CONNECTOR_WS_URL: 'wss://voice.arbio.example',
      },
      serverCfg,
      DUMMY_PEM
    );
    expect(gradiumReady.voicePipeline).toBe('gradium');
    expect(gradiumReady.gradiumLlmModel).toBe('gemini-2.5-flash');
    expect(gradiumReady.gradiumVoiceId).toBe('vjFyp2BcCyTlUmYb');
    expect(gradiumReady.vonageAudioConnectorEnabled).toBe(true);
    expect(gradiumReady.vonageAudioConnectorWsUrl).toBe('wss://voice.arbio.example');
    expect(capabilitiesFrom(gradiumReady).voice).toBe(true);

    // Rejects conflicting flags, invalid voice IDs, and private/non-TLS Audio Connector URLs
    expect(() =>
      providerConfigFrom(
        { VOICE_PIPELINE_MODE: 'gemini_live', GRADIUM_VOICE_PIPELINE_ENABLED: 'true' },
        serverCfg,
        undefined
      )
    ).toThrow(/Conflicting/);
    expect(() =>
      providerConfigFrom({ GRADIUM_VOICE_ID: '../bad voice' }, serverCfg, undefined)
    ).toThrow(/GRADIUM_VOICE_ID/);
    expect(() =>
      providerConfigFrom(
        { VONAGE_AUDIO_CONNECTOR_WS_URL: 'wss://127.0.0.1:3001/ws' },
        serverCfg,
        undefined
      )
    ).toThrow(/public host/);
    expect(() =>
      providerConfigFrom(
        { VONAGE_AUDIO_CONNECTOR_WS_URL: 'ws://voice.arbio.example/ws' },
        serverCfg,
        undefined
      )
    ).toThrow(/wss:\/\//);
  });
});

describe('Vonage Video Audio Connector SDK helpers', () => {
  const baseConfig: ProviderConfig = {
    liveModel: 'gemini-3.8-live',
    supervisorModel: 'gemini-3.5-flash',
    translationModel: 'gradium-s2s',
    vonageApplicationId: '00000000-1111-2222-3333-444444444444',
    vonagePrivateKey: DUMMY_PEM,
    publicBaseUrl: 'http://127.0.0.1:3001',
    voicePipeline: 'gradium',
  };

  it('connects bidirectional 24kHz PCM16 WebSocket streams, disconnects cleanly, and blocks SSRF URIs', async () => {
    const connectToWebsocket = vi.fn().mockResolvedValue({
      id: 'ws-call-101',
      connectionId: 'conn-vonage-101',
    });
    const disconnectWebsocket = vi.fn().mockResolvedValue(undefined);
    const generateClientToken = vi.fn().mockReturnValue('T1==tok_audio_connector');

    const result = await connectVonageAudioStream(
      baseConfig,
      '1_MX4session_room_abc',
      {
        wsUri: 'wss://voice.arbio.example/api/vonage/audio/ses_1',
        headers: { 'x-vonage-bridge-token': 'tok_123' },
      },
      {
        createVideoClient: () => ({
          createSession: vi.fn(),
          generateClientToken,
          connectToWebsocket,
          disconnectWebsocket,
        }),
      }
    );

    expect(result).toEqual({
      id: 'ws-call-101',
      connectionId: 'conn-vonage-101',
      audioRate: 24000,
      bidirectional: true,
    });
    expect(connectToWebsocket).toHaveBeenCalledWith(
      '1_MX4session_room_abc',
      'T1==tok_audio_connector',
      {
        uri: 'wss://voice.arbio.example/api/vonage/audio/ses_1',
        audioRate: 24000,
        bidirectional: true,
        headers: { 'x-vonage-bridge-token': 'tok_123' },
      }
    );

    await disconnectVonageAudioStream(baseConfig, 'ws-call-101', {
      createVideoClient: () => ({
        createSession: vi.fn(),
        generateClientToken,
        connectToWebsocket,
        disconnectWebsocket,
      }),
    });
    expect(disconnectWebsocket).toHaveBeenCalledWith('ws-call-101');

    // SSRF / non-TLS URI guard
    await expect(
      connectVonageAudioStream(baseConfig, '1_MX4session_room_abc', {
        wsUri: 'wss://169.254.169.254/latest',
      })
    ).rejects.toThrow(ProviderError);
    await expect(
      connectVonageAudioStream(baseConfig, '1_MX4session_room_abc', {
        wsUri: 'wss://voice.arbio.example/path?token=leak',
      })
    ).rejects.toThrow(ProviderError);
  });
});

describe('VonageAudioBridge bidirectional binary PCM16 streaming', () => {
  it('enforces constant-time token auth, coalesces 20ms->80ms inbound PCM, paces 20ms outbound PCM, and sends websocket:clear on barge-in', async () => {
    const providers = createFakeProviders({ vonage: true });
    const context = createFakeContext();
    const controller = new SessionController({
      providers,
      context,
      persistence: new MemoryPersistence(),
      unitId: DEMO_UNIT,
      webOrigin: ORIGIN,
    });
    const bridge = new VonageAudioBridge({ controller, frameIntervalMs: 10 });
    const port = await freePort();
    const app = createArbioStationServer({
      controller,
      allowedOrigins: [ORIGIN],
      allowedHosts: [`127.0.0.1:${port}`],
      vonageAudioBridge: bridge,
    });
    running.push(app);
    await new Promise<void>((resolve) => app.server.listen(port, '127.0.0.1', () => resolve()));

    const created = await controller.createSession({
      language: 'en',
      humanLanguage: 'de',
      transport: 'vonage',
    });
    const sessionId = created.session.id;

    // Guest joins so SessionRuntime opens the AI voice + STT slots
    controller.store.join(sessionId, 'guest');
    await controller.runtime(sessionId).participantJoined();

    const token = bridge.issueBridgeToken(sessionId);

    // 1. Missing or wrong token MUST be rejected at HTTP upgrade (401)
    await expect(
      new Promise<void>((resolve, reject) => {
        const bad = new WebSocket(`ws://127.0.0.1:${port}/api/vonage/audio/${sessionId}`, {
          headers: { 'x-vonage-bridge-token': 'wrong-token' },
        });
        bad.once('open', () => resolve());
        bad.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      })
    ).rejects.toThrow('HTTP 401');

    // 2. Query string tokens MUST be rejected (400)
    await expect(
      new Promise<void>((resolve, reject) => {
        const qs = new WebSocket(
          `ws://127.0.0.1:${port}/api/vonage/audio/${sessionId}?token=${token}`
        );
        qs.once('open', () => resolve());
        qs.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      })
    ).rejects.toThrow('HTTP 400');

    // 3. Valid constant-time authenticated bridge connects and negotiates 24kHz PCM16
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/vonage/audio/${sessionId}`, {
      headers: { 'x-vonage-bridge-token': token },
    });
    const receivedBinary: Buffer[] = [];
    const receivedControl: Array<Record<string, unknown>> = [];

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        receivedBinary.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      } else {
        receivedControl.push(JSON.parse(data.toString()) as Record<string, unknown>);
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    ws.send(
      JSON.stringify({
        event: 'websocket:connected',
        'content-type': 'audio/l16;rate=24000',
      })
    );

    // 4. Send four 20 ms raw binary PCM16 frames @ 24 kHz (960 bytes each = 3,840 bytes = 80 ms)
    for (let i = 0; i < 4; i += 1) {
      ws.send(makePcmFrame(960, 500 + i), { binary: true });
    }
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(bridge.stats.inboundBinaryFrames).toBe(4);
    expect(bridge.stats.inboundBatchesForwarded).toBe(1);
    const voiceConn = providers.open('voice')[0]!;
    expect(voiceConn.frames).toHaveLength(1);
    expect(voiceConn.frames[0]?.sampleRate).toBe(24_000);
    expect(voiceConn.frames[0]?.pcm.byteLength).toBe(3_840); // Exact 80 ms Gradium native frame!

    // 5. Outbound Gradium TTS 24 kHz audio (2,880 B = 60 ms = three 20 ms binary frames) streams back
    voiceConn.callbacks.onAudio({
      pcm: new Uint8Array(makePcmFrame(2_880, 900)),
      sampleRate: 24_000,
      modeEpoch: 0,
      recipient: 'guest',
      source: 'arbio-station',
    });

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(receivedBinary).toHaveLength(3);
    for (const chunk of receivedBinary) {
      expect(chunk.byteLength).toBe(960); // Exact 20 ms @ 24 kHz binary PCM16!
    }

    // 6. Barge-in / stop flushes queued outbound audio and sends Vonage `websocket:clear`
    voiceConn.callbacks.onAudio({
      pcm: new Uint8Array(makePcmFrame(9_600, 900)), // 10 frames queued
      sampleRate: 24_000,
      modeEpoch: 0,
      recipient: 'guest',
      source: 'arbio-station',
    });
    voiceConn.callbacks.onInterrupted?.();

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(receivedControl).toContainEqual({ event: 'websocket:clear' });
    expect(bridge.stats.clearEventsSent).toBeGreaterThanOrEqual(1);

    // 7. Negotiating 16 kHz resamples 24 kHz Gradium TTS output cleanly to 20 ms @ 16 kHz (640 B)
    receivedBinary.length = 0;
    ws.send(
      JSON.stringify({
        event: 'websocket:connected',
        'content-type': 'audio/l16;rate=16000',
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    // Must clear any halt window from the earlier barge-in by emitting a fresh assistant item
    voiceConn.callbacks.onTranscript({
      participantId: 'arbio-station',
      role: 'arbio-station',
      kind: 'assistant',
      language: 'en',
      text: 'Fresh reply after barge-in.',
      sourceIds: [],
      delivery: 'generated',
      recipient: 'guest',
      provider: 'gradium-voice-pipeline',
      modeEpoch: 0,
      final: true,
    });
    voiceConn.callbacks.onAudio({
      pcm: new Uint8Array(makePcmFrame(1_920, 700)), // 40 ms @ 24 kHz -> 40 ms @ 16 kHz = 1,280 B = two 640 B frames
      sampleRate: 24_000,
      modeEpoch: 0,
      recipient: 'guest',
      source: 'arbio-station',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(receivedBinary).toHaveLength(2);
    for (const chunk of receivedBinary) {
      expect(chunk.byteLength).toBe(640); // Exact 20 ms @ 16 kHz binary PCM16!
    }

    ws.close();
  });

  it('auto-attaches connectRoomStream on Vonage session creation and calls disconnectRoomStream when session ends', async () => {
    const providers = createFakeProviders({ vonage: true });
    const context = createFakeContext();
    const controller = new SessionController({
      providers,
      context,
      persistence: new MemoryPersistence(),
      unitId: DEMO_UNIT,
      webOrigin: ORIGIN,
    });
    const connectRoomStream = vi.fn().mockResolvedValue({
      id: 'vonage-ws-call-99',
      connectionId: 'vonage-conn-99',
    });
    const disconnectRoomStream = vi.fn().mockResolvedValue(undefined);
    const bridge = new VonageAudioBridge({
      controller,
      publicWsBaseUrl: 'wss://voice.arbio.example',
      connectRoomStream,
      disconnectRoomStream,
    });
    const port = await freePort();
    const app = createArbioStationServer({
      controller,
      allowedOrigins: [ORIGIN],
      allowedHosts: [`127.0.0.1:${port}`],
      vonageAudioBridge: bridge,
    });
    running.push(app);
    await new Promise<void>((resolve) => app.server.listen(port, '127.0.0.1', () => resolve()));

    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ language: 'en', humanLanguage: 'de', transport: 'vonage' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string } };
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(connectRoomStream).toHaveBeenCalledWith(
      expect.objectContaining({
        vonageSessionId: 'vonage-dummy-session',
        wsUri: `wss://voice.arbio.example/api/vonage/audio/${body.session.id}`,
        audioRate: 24000,
        headers: expect.objectContaining({
          'x-vonage-bridge-token': expect.any(String),
        }),
      })
    );

    await controller.end(body.session.id, 'operator', 'done');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(disconnectRoomStream).toHaveBeenCalledWith('vonage-ws-call-99');
  });
});
