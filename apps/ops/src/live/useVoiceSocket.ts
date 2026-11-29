import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ClientCommand, ConversationMode, Role, RoomCredentials, ServerEvent, SessionSnapshot } from '@arbio-station/voice-protocol';
import { isExpectedTransitionalAudioRejection } from '@arbio-station/voice-client/lib/errorPresentation';
import { canUseMicrophone, isParticipantPresent, shouldAcceptGeneratedAudio, shouldSendCapturedAudio } from '@arbio-station/voice-client/lib/routing';
import { clientReducer, initialClientState, type ClientState } from '@arbio-station/voice-client/lib/sessionReducer';
import { ArbioStationSocketClient } from '@arbio-station/voice-client/lib/wsClient';
import { LocalOriginalPeer } from '@arbio-station/voice-client/media/localPeer';
import { type CapturedPcmFrame, MicrophoneCapture } from '@arbio-station/voice-client/media/microphoneCapture';
import { uint8ArrayToBase64 } from '@arbio-station/voice-client/media/pcm';
import { PlaybackController } from '@arbio-station/voice-client/media/playback';
import { VOICE_URL } from '../config';

const MAX_SOCKET_BUFFERED_BYTES = 192_000;

export interface VoiceSocketOptions {
  readonly sessionId: string;
  /** Capability token for this one session (operator or speaker). null = not connected. */
  readonly token: string | null;
  readonly socketUrl: string;
  readonly fetch?: typeof fetch;
}

export interface VoiceSocket {
  readonly state: ClientState;
  /** Role the voice server gave this connection (from its `ready` frame). */
  readonly role: Role | null;
  readonly room: RoomCredentials | null;
  readonly remoteOriginal: MediaStream | null;
  readonly changeMode: (mode: ConversationMode) => Promise<boolean>;
  readonly startMicrophone: () => Promise<void>;
  readonly stopMicrophone: () => Promise<void>;
  readonly setMuted: (muted: boolean) => void;
  readonly stopSpeaking: () => void;
  readonly sendText: (text: string) => boolean;
  readonly unlockPlayback: () => Promise<boolean>;
  readonly reconnect: () => void;
  readonly dismissError: () => void;
}

/** Mode over HTTP when the socket is down (CONTRACTS.md §3: operator token of that session). */
export async function setModeHttp(sessionId: string, token: string, mode: ConversationMode, f: typeof fetch = (i, init) => globalThis.fetch(i, init)): Promise<SessionSnapshot | null> {
  const res = await f(`${VOICE_URL}/api/sessions/${encodeURIComponent(sessionId)}/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) throw new Error(`mode: HTTP ${res.status}`);
  const body = (await res.json().catch(() => null)) as SessionSnapshot | { session?: SessionSnapshot } | null;
  if (body && 'modeEpoch' in body) return body;
  return (body as { session?: SessionSnapshot } | null)?.session ?? null;
}

/**
 * One authenticated voice WebSocket (packages/voice-protocol). Shows the live transcript; when
 * the server role may speak (`human`), it also runs the microphone, plays translated audio and,
 * in direct mode on the local transport, the original-voice peer.
 */
export function useVoiceSocket(opts: VoiceSocketOptions): VoiceSocket {
  const { sessionId, token, socketUrl } = opts;
  const [state, dispatch] = useReducer(clientReducer, initialClientState);
  const [role, setRole] = useState<Role | null>(null);
  const [room, setRoom] = useState<RoomCredentials | null>(null);
  const [remoteOriginal, setRemoteOriginal] = useState<MediaStream | null>(null);
  const socketRef = useRef<ArbioStationSocketClient | null>(null);
  const snapshotRef = useRef<SessionSnapshot | null>(null);
  const roleRef = useRef<Role | null>(null);
  const playbackRef = useRef<PlaybackController | null>(null);
  const captureRef = useRef<MicrophoneCapture | null>(null);
  const peerRef = useRef<LocalOriginalPeer | null>(null);
  const pendingSignals = useRef<unknown[]>([]);
  const seqRef = useRef(0);
  const fetchRef = useRef(opts.fetch);
  fetchRef.current = opts.fetch;

  const stopPeer = useCallback(() => {
    const peer = peerRef.current;
    peerRef.current = null;
    if (peer) void peer.stop(true);
    setRemoteOriginal(null);
    dispatch({ type: 'peer', peer: 'inactive' });
  }, []);

  const syncPeer = useCallback(() => {
    const snapshot = snapshotRef.current;
    const r = roleRef.current;
    const stream = captureRef.current?.stateStream ?? null;
    const want = !!snapshot && snapshot.status === 'active' && snapshot.mode !== 'ai' && r === 'human' && !!stream && isParticipantPresent(snapshot, 'guest') && (room?.provider ?? snapshot.transport) === 'local';
    if (!want || !stream) {
      if (peerRef.current) stopPeer();
      return;
    }
    if (peerRef.current) {
      peerRef.current.start(stream);
      return;
    }
    const peer = new LocalOriginalPeer('human', {
      sendSignal: (signal) => socketRef.current?.send({ type: 'signal', target: 'guest', data: signal }),
      onRemoteStream: (s) => peerRef.current === peer && setRemoteOriginal(s),
      onState: (p) => peerRef.current === peer && dispatch({ type: 'peer', peer: p }),
      onError: (error) => peerRef.current === peer && dispatch({ type: 'local-error', error }),
    });
    peerRef.current = peer;
    peer.start(stream);
    for (const s of pendingSignals.current.splice(0)) void peer.handleSignal(s);
  }, [room, stopPeer]);

  const syncPeerRef = useRef(syncPeer);
  syncPeerRef.current = syncPeer;

  const onEvent = useCallback((event: ServerEvent) => {
    switch (event.type) {
      case 'ready':
        roleRef.current = event.role;
        seqRef.current = 0;
        setRole(event.role);
        setRoom(event.room);
        return;
      case 'snapshot':
        snapshotRef.current = event.session;
        playbackRef.current?.setModeEpoch(event.session.modeEpoch);
        dispatch({ type: 'snapshot', snapshot: event.session });
        syncPeerRef.current();
        return;
      case 'error':
        if (isExpectedTransitionalAudioRejection(event.code)) return;
        dispatch({ type: 'server-error', error: { code: event.code, message: event.message } });
        return;
      case 'audio': {
        const snap = snapshotRef.current;
        const r = roleRef.current;
        if (!snap || !r) return;
        if (!shouldAcceptGeneratedAudio({ role: r, event, currentModeEpoch: snap.modeEpoch, sessionActive: snap.status === 'active' })) return;
        playbackRef.current?.enqueue(event);
        return;
      }
      case 'stopped':
        playbackRef.current?.cancelEpoch(event.modeEpoch);
        return;
      case 'signal': {
        if (roleRef.current !== 'human' || event.from !== 'guest') return;
        const peer = peerRef.current;
        if (peer) void peer.handleSignal(event.data);
        else pendingSignals.current = [...pendingSignals.current, event.data].slice(-50);
        return;
      }
      default:
        return;
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    playbackRef.current = new PlaybackController({
      onState: (playback) => dispatch({ type: 'playback', playback }),
      onAcknowledgement: (itemId, delivery) => socketRef.current?.send({ type: 'playback', itemId, delivery }),
    });
    const socket = new ArbioStationSocketClient(
      { url: socketUrl, token, reconnect: true },
      {
        onEvent,
        onState: (connection, reconnectAttempt) => dispatch({ type: 'connection', connection, reconnectAttempt }),
        onError: (error) => dispatch({ type: 'local-error', error }),
      },
    );
    socketRef.current = socket;
    socket.connect();
    return () => {
      socket.close();
      socketRef.current = null;
      const capture = captureRef.current;
      captureRef.current = null;
      void capture?.stop();
      const peer = peerRef.current;
      peerRef.current = null;
      void peer?.stop(false);
      const playback = playbackRef.current;
      playbackRef.current = null;
      void playback?.dispose();
      snapshotRef.current = null;
      roleRef.current = null;
      setRole(null);
      setRemoteOriginal(null);
      dispatch({ type: 'reset-media' });
    };
  }, [token, socketUrl, onEvent]);

  const sendFrame = useCallback((frame: CapturedPcmFrame) => {
    const snap = snapshotRef.current;
    const socket = socketRef.current;
    const r = roleRef.current;
    if (!snap || snap.status !== 'active' || !socket?.isOpen() || !r) return;
    if (!shouldSendCapturedAudio(r, snap.mode)) return;
    if (socket.bufferedAmount() > MAX_SOCKET_BUFFERED_BYTES) return;
    seqRef.current += 1;
    const cmd: ClientCommand = { type: 'audio', pcm: uint8ArrayToBase64(frame.pcm), sampleRate: frame.sampleRate, sequence: seqRef.current, modeEpoch: snap.modeEpoch };
    socket.send(cmd);
  }, []);

  const startMicrophone = useCallback(async () => {
    const r = roleRef.current;
    if (!r || !canUseMicrophone(r)) return;
    await playbackRef.current?.unlock();
    captureRef.current ??= new MicrophoneCapture({
      onFrame: sendFrame,
      onActivity: (level) => dispatch({ type: 'input-level', level }),
      onState: (microphone) => dispatch({ type: 'microphone', microphone }),
      onError: (error) => dispatch({ type: 'local-error', error }),
    });
    try {
      await captureRef.current.start();
      syncPeerRef.current();
    } catch {
      // MicrophoneCapture already put the failure into the visible state.
    }
  }, [sendFrame]);

  const stopMicrophone = useCallback(async () => {
    const c = captureRef.current;
    captureRef.current = null;
    await c?.stop();
    syncPeerRef.current();
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    captureRef.current?.setMuted(muted);
    socketRef.current?.send({ type: 'mute', muted });
  }, []);

  const changeMode = useCallback(
    async (mode: ConversationMode) => {
      if (socketRef.current?.send({ type: 'mode', mode })) return true;
      if (!token) return false;
      try {
        const snap = await setModeHttp(sessionId, token, mode, fetchRef.current);
        if (snap) {
          snapshotRef.current = snap;
          dispatch({ type: 'snapshot', snapshot: snap });
        }
        return true;
      } catch (e) {
        dispatch({ type: 'local-error', error: { code: 'mode-failed', message: e instanceof Error ? e.message : 'mode-failed' } });
        return false;
      }
    },
    [sessionId, token],
  );

  const sendText = useCallback((text: string) => {
    const snap = snapshotRef.current;
    if (!snap || snap.status !== 'active' || roleRef.current !== 'human' || !text.trim()) return false;
    return socketRef.current?.send({ type: 'text', text: text.trim(), language: snap.humanLanguage }) ?? false;
  }, []);

  return {
    state,
    role,
    room,
    remoteOriginal,
    changeMode,
    startMicrophone,
    stopMicrophone,
    setMuted,
    stopSpeaking: () => {
      playbackRef.current?.stopAll(true);
      socketRef.current?.send({ type: 'stop' });
    },
    sendText,
    unlockPlayback: async () => (await playbackRef.current?.unlock()) ?? false,
    reconnect: () => socketRef.current?.reconnectNow(),
    dismissError: () => dispatch({ type: 'clear-error' }),
  };
}
