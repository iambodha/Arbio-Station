import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { CaseDraftSnapshot, ClientCommand, ConversationMode, Role, RoomCredentials, ServerEvent, SessionSnapshot } from '@arbio-station/voice-contracts';
import type { AccessReady } from './auth';
import {
  endSessionHttp,
  fetchCaseDraft,
  fetchGuidance,
  fetchSession,
  fetchSessionTrace,
  setSessionMode,
  submitCaseDraft as submitCaseDraftApi,
  updateCaseDraft as updateCaseDraftApi,
  uploadCasePhoto as uploadCasePhotoApi
} from './api';
import type { CaseFact, CasePhoto, CaseSubmitResponse } from './protocol';
import { ArbioStationSocketClient } from './wsClient';
import {
  canControlMode,
  canUseMicrophone,
  canViewPrivateGuidance,
  isSignalPermitted,
  oppositeConversationRole,
  shouldAcceptGeneratedAudio,
  shouldRenderOriginalAudio,
  shouldSendCapturedAudio
} from './routing';
import { isExpectedTransitionalAudioRejection } from './errorPresentation';
import { PostStopSuppression, resolvePostStopSuppression } from './postStopSuppression';
import { markPlaybackTransportLoss } from './playbackTransportLoss';
import { clientReducer, initialClientState, type ClientState } from './sessionReducer';
import { MicrophoneCapture, type CapturedPcmFrame } from '../media/microphoneCapture';
import { uint8ArrayToBase64 } from '../media/pcm';
import { PlaybackController } from '../media/playback';
import { LocalOriginalPeer } from '../media/localPeer';
import { VonageOriginals } from '../media/vonageOriginals';

const MAX_SOCKET_BUFFERED_BYTES = 192_000;
const DROP_NOTICE_INTERVAL_MS = 5_000;

export interface SessionControllerActions {
  startMicrophone: () => Promise<void>;
  setMuted: (muted: boolean) => void;
  stopSpeaking: () => void;
  endSession: () => Promise<void>;
  changeMode: (mode: ConversationMode) => Promise<boolean>;
  sendTypedText: (text: string) => boolean;
  reconnectNow: () => void;
  unlockPlayback: () => Promise<boolean>;
  setOriginalsEnabled: (enabled: boolean) => void;
  refreshGuidance: () => Promise<void>;
  refreshTrace: () => Promise<void>;
  clearTrace: () => void;
  refreshCaseDraft: () => Promise<void>;
  updateCaseDraft: (patch: { summary?: string; facts?: CaseFact[]; attemptedSteps?: string[] }) => Promise<CaseDraftSnapshot>;
  uploadCasePhoto: (file: File, caption: string) => Promise<CasePhoto>;
  submitCaseDraft: (input?: {
    summary?: string;
    facts?: CaseFact[];
    attemptedSteps?: string[];
    situationId?: string;
    estimatedCostEur?: number;
  }) => Promise<CaseSubmitResponse>;
  dismissError: () => void;
}

export interface SessionController {
  state: ClientState;
  sessionId: string;
  token: string;
  role: Role;
  room: RoomCredentials | null;
  remoteOriginalStream: MediaStream | null;
  originalAudible: boolean;
  actions: SessionControllerActions;
}

export function buildSocketUrl(sessionId: string, locationLike: Pick<Location, 'protocol' | 'host'>): string {
  const protocol = locationLike.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${locationLike.host}/api/sessions/${encodeURIComponent(sessionId)}/socket`;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}

export function useSessionController(access: AccessReady): SessionController {
  const [state, dispatch] = useReducer(clientReducer, initialClientState);
  const [serverRole, setServerRole] = useState<Role>(access.role);
  const [room, setRoom] = useState<RoomCredentials | null>(null);
  const [remoteOriginalStream, setRemoteOriginalStream] = useState<MediaStream | null>(null);

  const snapshotRef = useRef<SessionSnapshot | null>(null);
  const actualRoleRef = useRef<Role>(access.role);
  const socketRef = useRef<ArbioStationSocketClient | null>(null);
  const playbackRef = useRef<PlaybackController | null>(null);
  const captureRef = useRef<MicrophoneCapture | null>(null);
  const peerRef = useRef<LocalOriginalPeer | null>(null);
  const vonageRef = useRef<VonageOriginals | null>(null);
  const vonageStreamRef = useRef<MediaStream | null>(null);
  const pendingSignalsRef = useRef<unknown[]>([]);
  const lastActivityRef = useRef({ atMs: 0, level: 0 });
  const lastDropNoticeRef = useRef(0);
  const droppedFramesRef = useRef(0);
  const outboundAudioSequenceRef = useRef(0);
  const postStopSuppressionRef = useRef<PostStopSuppression | null>(null);
  const guidanceLoadAttemptedRef = useRef(false);

  const cleanupMedia = useCallback(async (notifyPeer = true): Promise<void> => {
    const capture = captureRef.current;
    captureRef.current = null;
    const peer = peerRef.current;
    peerRef.current = null;
    const vonage = vonageRef.current;
    vonageRef.current = null;
    vonageStreamRef.current = null;
    const playback = playbackRef.current;
    playbackRef.current = null;

    const cleanupTasks: Promise<void>[] = [];
    if (capture) cleanupTasks.push(capture.stop());
    if (peer) cleanupTasks.push(peer.stop(notifyPeer));
    if (vonage) cleanupTasks.push(vonage.stop());
    if (playback) cleanupTasks.push(playback.dispose());
    await Promise.allSettled(cleanupTasks);
    setRemoteOriginalStream(null);
    dispatch({ type: 'reset-media' });
  }, []);

  const applySnapshot = useCallback((snapshot: SessionSnapshot): void => {
    snapshotRef.current = snapshot;
    playbackRef.current?.setModeEpoch(snapshot.modeEpoch);
    const recipientRole = actualRoleRef.current;
    if (recipientRole === 'guest' || recipientRole === 'human') {
      // Transcript finality is tracked as transcript evidence only. It is deliberately
      // not treated as end-of-audio evidence because the current shared protocol has
      // no such marker and trailing PCM can follow final text.
      for (const item of snapshot.transcript) {
        if ((item.kind === 'assistant' || item.kind === 'translation') && item.recipient === recipientRole && item.final) {
          playbackRef.current?.markItemEndBoundary(item.id);
        }
      }
    }
    dispatch({ type: 'snapshot', snapshot });
    if (snapshot.status === 'ended') {
      postStopSuppressionRef.current = null;
      playbackRef.current?.stopAll(true);
      void cleanupMedia(false);
    }
  }, [cleanupMedia]);

  const handleServerEvent = useCallback((event: ServerEvent): void => {
    if (event.type === 'ready') {
      actualRoleRef.current = event.role;
      outboundAudioSequenceRef.current = 0;
      setServerRole(event.role);
      setRoom(event.room);
      return;
    }

    if (event.type === 'snapshot') {
      applySnapshot(event.session);
      return;
    }

    if (event.type === 'guidance') {
      // Defence in depth: even a misrouted server event is not surfaced to a guest.
      if (canViewPrivateGuidance(actualRoleRef.current)) dispatch({ type: 'guidance', guidance: event.guidance });
      return;
    }

    if (event.type === 'case_draft') {
      dispatch({ type: 'case-draft', draft: event.draft });
      return;
    }

    if (event.type === 'ticket_status') {
      dispatch({ type: 'ticket-status', tickets: event.tickets });
      return;
    }

    if (event.type === 'trace') {
      // Defence in depth: staff/operator execution traces must never be stored or rendered for guests.
      if (canViewPrivateGuidance(actualRoleRef.current)) {
        dispatch({ type: 'trace-step', step: event.step });
      }
      return;
    }

    if (event.type === 'error') {
      // Defence in depth for transitional races: an already-sent frame can cross a
      // mode/mute epoch boundary. Current servers drop those silently; if one still
      // arrives, it must not become a persistent red participant banner. Malformed,
      // rate-limited, permission and provider failures remain visible errors.
      if (isExpectedTransitionalAudioRejection(event.code)) return;
      dispatch({ type: 'server-error', error: { code: event.code, message: event.message } });
      return;
    }

    if (event.type === 'audio') {
      const snapshot = snapshotRef.current;
      if (!snapshot) return;
      const accepted = shouldAcceptGeneratedAudio({
        role: actualRoleRef.current,
        event,
        currentModeEpoch: snapshot.modeEpoch,
        sessionActive: snapshot.status === 'active'
      });
      if (!accepted) return;
      const suppression = postStopSuppressionRef.current;
      if (suppression) {
        const admission = suppression.admissionFor(event);
        if (admission.suppress) {
          // A locally suppressed item is interrupted/unknown evidence, never a silent gap
          // that could later be upgraded into a complete-render claim.
          if (event.itemId) playbackRef.current?.noteItemSuppressed(event.itemId);
          else dispatch({ type: 'unaccounted-playback-loss' });
          return;
        }
      }
      playbackRef.current?.enqueue(event);
      return;
    }

    if (event.type === 'stopped') {
      postStopSuppressionRef.current?.markServerStopped();
      playbackRef.current?.cancelEpoch(event.modeEpoch);
      return;
    }

    if (event.type === 'signal') {
      const role = actualRoleRef.current;
      if (role !== 'guest' && role !== 'human') return;
      if (event.from === role) return;
      const peer = peerRef.current;
      if (peer) void peer.handleSignal(event.data);
      else {
        pendingSignalsRef.current.push(event.data);
        if (pendingSignalsRef.current.length > 50) pendingSignalsRef.current.splice(0, pendingSignalsRef.current.length - 50);
      }
    }
  }, [applySnapshot]);

  const handleSocketError = useCallback((error: { code: string; message: string }): void => {
    dispatch({ type: 'local-error', error });
  }, []);

  useEffect(() => {
    let disposed = false;
    playbackRef.current = new PlaybackController({
      onState: (playback) => dispatch({ type: 'playback', playback }),
      onAcknowledgement: (itemId, delivery) => {
        socketRef.current?.send({ type: 'playback', itemId, delivery });
      }
    });

    let transportConnected = false;
    const socket = new ArbioStationSocketClient(
      { url: buildSocketUrl(access.sessionId, window.location), token: access.token, reconnect: true },
      {
        onEvent: handleServerEvent,
        onState: (connection, reconnectAttempt) => {
          if (connection === 'connected') {
            transportConnected = true;
          } else if (transportConnected) {
            transportConnected = false;
            // Generated audio is streamed only to the live socket and has no replay or
            // per-item sequence continuity. Pending/heard items are certainly suspect;
            // current-epoch generated transcript items are also capped because the client
            // cannot prove generation had not overlapped the blackout before first audio.
            if (playbackRef.current) markPlaybackTransportLoss(playbackRef.current, snapshotRef.current, actualRoleRef.current);
            // A pre-blackout stop boundary may have been lost with the socket. Do not keep
            // an unsatisfiable boundary wait alive across a new transport generation.
            postStopSuppressionRef.current = null;
          }
          dispatch({ type: 'connection', connection, reconnectAttempt });
        },
        onError: handleSocketError
      }
    );
    socketRef.current = socket;
    socket.connect();

    fetchSession(access.sessionId, access.token)
      .then((snapshot) => {
        if (!disposed && !snapshotRef.current) applySnapshot(snapshot);
      })
      .catch((error: unknown) => {
        if (!disposed && !snapshotRef.current) {
          dispatch({ type: 'local-error', error: { code: 'session-load-failed', message: errorMessage(error, 'The session could not be loaded.') } });
        }
      });

    fetchCaseDraft(access.sessionId, access.token)
      .then((result) => {
        if (!disposed) {
          dispatch({ type: 'case-draft', draft: result.draft });
          dispatch({ type: 'ticket-status', tickets: result.tickets });
        }
      })
      .catch(() => {
        // Ignore gracefully so minimal servers or existing tests never show a spurious error banner.
      });

    if (canViewPrivateGuidance(access.role)) {
      fetchSessionTrace(access.sessionId, access.token)
        .then((result) => {
          if (!disposed) {
            dispatch({ type: 'trace-replace', steps: result.steps });
          }
        })
        .catch(() => {
          // Ignore gracefully if the trace endpoint is unavailable; never emit a global error banner.
        });
    }

    return () => {
      disposed = true;
      socket.close();
      socketRef.current = null;
      void cleanupMedia(false);
    };
  }, [access.role, access.sessionId, access.token, applySnapshot, cleanupMedia, handleServerEvent, handleSocketError]);

  const syncOriginalTransport = useCallback((): void => {
    const snapshot = snapshotRef.current;
    const role = actualRoleRef.current;
    const stream = captureRef.current?.stateStream ?? null;
    const participant = role === 'guest' || role === 'human';
    const desired = Boolean(snapshot && snapshot.status === 'active' && snapshot.mode !== 'ai' && participant);

    if (!desired) {
      const peer = peerRef.current;
      peerRef.current = null;
      if (peer) void peer.stop(true);
      const vonage = vonageRef.current;
      vonageRef.current = null;
      vonageStreamRef.current = null;
      if (vonage) void vonage.stop();
      setRemoteOriginalStream(null);
      dispatch({ type: 'peer', peer: 'inactive' });
      return;
    }

    if (!snapshot || !stream) return;
    if (role !== 'guest' && role !== 'human') return;
    const otherRole = oppositeConversationRole(role);
    const otherPresent = snapshot.participants.some((participant) => participant.role === otherRole);
    if (!otherPresent) {
      const peer = peerRef.current;
      peerRef.current = null;
      if (peer) void peer.stop(true);
      const vonage = vonageRef.current;
      vonageRef.current = null;
      vonageStreamRef.current = null;
      if (vonage) void vonage.stop();
      setRemoteOriginalStream(null);
      dispatch({ type: 'peer', peer: 'inactive' });
      return;
    }
    const transport = room?.provider ?? snapshot.transport;

    if (transport === 'vonage') {
      if (!room || room.provider !== 'vonage') return;
      const peer = peerRef.current;
      peerRef.current = null;
      if (peer) void peer.stop(true);
      // Microphone reacquisition creates a new stream/track identity. The OpenTok publisher
      // owns its original clone and cannot be given a replacement in-place, so the room
      // adapter is recreated instead of retaining a dead publication track.
      if (vonageRef.current && vonageStreamRef.current !== stream) {
        const oldVonage = vonageRef.current;
        vonageRef.current = null;
        vonageStreamRef.current = null;
        void oldVonage.stop();
      }
      if (!vonageRef.current) {
        const vonage = new VonageOriginals({
          onState: (peerState) => {
            if (vonageRef.current === vonage) dispatch({ type: 'peer', peer: peerState });
          },
          onError: (error) => {
            if (vonageRef.current === vonage) dispatch({ type: 'local-error', error });
          }
        });
        vonageRef.current = vonage;
        vonageStreamRef.current = stream;
        void vonage.start(room, stream);
      }
      return;
    }

    const vonage = vonageRef.current;
    vonageRef.current = null;
    vonageStreamRef.current = null;
    if (vonage) void vonage.stop();

    if (!peerRef.current) {
      const peer = new LocalOriginalPeer(role, {
        sendSignal: (signal) => {
          const target = oppositeConversationRole(role);
          if (isSignalPermitted(role, target)) socketRef.current?.send({ type: 'signal', target, data: signal });
        },
        onRemoteStream: (remoteStream) => {
          if (peerRef.current === peer) setRemoteOriginalStream(remoteStream);
        },
        onState: (peerState) => {
          if (peerRef.current === peer) dispatch({ type: 'peer', peer: peerState });
        },
        onError: (error) => {
          if (peerRef.current === peer) dispatch({ type: 'local-error', error });
        }
      });
      peerRef.current = peer;
      peer.start(stream);
      const pending = pendingSignalsRef.current.splice(0);
      for (const signal of pending) void peer.handleSignal(signal);
    } else {
      peerRef.current.start(stream);
    }
  }, [room]);

  useEffect(() => {
    syncOriginalTransport();
  }, [state.snapshot, state.microphone, serverRole, syncOriginalTransport]);

  const sendCapturedFrame = useCallback((frame: CapturedPcmFrame): void => {
    const snapshot = snapshotRef.current;
    const socket = socketRef.current;
    if (!snapshot || snapshot.status !== 'active' || !socket?.isOpen()) return;
    if (!shouldSendCapturedAudio(actualRoleRef.current, snapshot.mode)) return;

    if (socket.bufferedAmount() > MAX_SOCKET_BUFFERED_BYTES) {
      droppedFramesRef.current += 1;
      const now = performance.now();
      if (now - lastDropNoticeRef.current > DROP_NOTICE_INTERVAL_MS) {
        lastDropNoticeRef.current = now;
        dispatch({
          type: 'local-error',
          error: {
            code: 'audio-backpressure',
            message: `The connection cannot keep up with microphone audio; ${droppedFramesRef.current} frame${droppedFramesRef.current === 1 ? '' : 's'} were not sent.`
          }
        });
      }
      return;
    }

    outboundAudioSequenceRef.current += 1;
    const command: ClientCommand = {
      type: 'audio',
      pcm: uint8ArrayToBase64(frame.pcm),
      sampleRate: frame.sampleRate,
      sequence: outboundAudioSequenceRef.current,
      modeEpoch: snapshot.modeEpoch
    };
    if (!socket.send(command)) droppedFramesRef.current += 1;
  }, []);

  const startMicrophone = useCallback(async (): Promise<void> => {
    if (!canUseMicrophone(actualRoleRef.current)) return;
    if (!captureRef.current) {
      captureRef.current = new MicrophoneCapture({
        onFrame: sendCapturedFrame,
        onActivity: (level) => {
          const now = performance.now();
          const last = lastActivityRef.current;
          const changedEnough = Math.abs(level - last.level) > 0.04;
          if (now - last.atMs > 100 || (level === 0 && last.level !== 0) || (level > 0.5 && changedEnough)) {
            lastActivityRef.current = { atMs: now, level };
            dispatch({ type: 'input-level', level });
          }
        },
        onState: (microphone) => dispatch({ type: 'microphone', microphone }),
        onError: handleSocketError
      });
    }

    try {
      await captureRef.current.start();
      syncOriginalTransport();
    } catch {
      // MicrophoneCapture has already mapped permission/device failure into visible state.
    }
  }, [handleSocketError, sendCapturedFrame, syncOriginalTransport]);

  const setMuted = useCallback((muted: boolean): void => {
    // Local capture is muted first so a network round trip can never extend publication.
    captureRef.current?.setMuted(muted);
    // Vonage receives a dedicated clone because the room SDK owns/stops its publication
    // track; clone mute state does not follow the source track automatically.
    vonageRef.current?.setMuted(muted);
    socketRef.current?.send({ type: 'mute', muted });
  }, []);

  const stopSpeaking = useCallback((): void => {
    const snapshot = snapshotRef.current;
    const role = actualRoleRef.current;
    // Local interruption evidence is queued before the stop command so normal socket
    // ordering does not make the server's own interrupted marker reject a late client ack.
    playbackRef.current?.stopAll(true);
    const sent = socketRef.current?.send({ type: 'stop' }) ?? false;
    if (!sent) {
      if (role === 'guest' || role === 'human') {
        dispatch({
          type: 'local-error',
          error: { code: 'stop-send-failed', message: 'The stop request could not be sent because the session connection is interrupted.' }
        });
      }
      return;
    }
    if (role === 'guest' || role === 'human') {
      postStopSuppressionRef.current = resolvePostStopSuppression({
        sendSucceeded: sent,
        snapshot,
        recipient: role,
        playbackItemIds: playbackRef.current?.itemIdsWithPlaybackEvidence() ?? [],
        existing: postStopSuppressionRef.current
      });
    } else {
      postStopSuppressionRef.current = null;
    }
  }, []);

  const endSession = useCallback(async (): Promise<void> => {
    // Acknowledge interrupted playback before the end command so transport ordering
    // preserves honest delivery evidence rather than losing it after finalisation.
    playbackRef.current?.stopAll(true);
    const sent = socketRef.current?.send({ type: 'end' }) ?? false;
    if (!sent) {
      try {
        await endSessionHttp(access.sessionId, access.token);
      } catch (error: unknown) {
        dispatch({ type: 'local-error', error: { code: 'end-failed', message: errorMessage(error, 'The session end command failed.') } });
      }
    }
    // Media cleanup is intentionally not dependent on provider or server finalisation.
    await cleanupMedia(true);
  }, [access.sessionId, access.token, cleanupMedia]);

  const changeMode = useCallback(async (mode: ConversationMode): Promise<boolean> => {
    if (!canControlMode(actualRoleRef.current)) return false;
    if (socketRef.current?.send({ type: 'mode', mode })) return true;
    try {
      const snapshot = await setSessionMode(access.sessionId, access.token, mode);
      applySnapshot(snapshot);
      return true;
    } catch (error: unknown) {
      dispatch({ type: 'local-error', error: { code: 'mode-failed', message: errorMessage(error, 'The mode change failed.') } });
      return false;
    }
  }, [access.sessionId, access.token, applySnapshot]);

  const sendTypedText = useCallback((text: string): boolean => {
    const snapshot = snapshotRef.current;
    const role = actualRoleRef.current;
    if (!snapshot || snapshot.status !== 'active' || (role !== 'guest' && role !== 'human')) return false;
    const trimmed = text.trim();
    if (!trimmed) return false;
    return socketRef.current?.send({
      type: 'text',
      text: trimmed,
      language: role === 'human' ? snapshot.humanLanguage : snapshot.language
    }) ?? false;
  }, []);

  const reconnectNow = useCallback((): void => {
    socketRef.current?.reconnectNow();
  }, []);

  const unlockPlayback = useCallback(async (): Promise<boolean> => {
    return playbackRef.current?.unlock() ?? false;
  }, []);

  const setOriginalsEnabled = useCallback((enabled: boolean): void => {
    dispatch({ type: 'originals-enabled', enabled });
  }, []);

  const refreshGuidance = useCallback(async (): Promise<void> => {
    if (!canViewPrivateGuidance(actualRoleRef.current)) return;
    try {
      const result = await fetchGuidance(access.sessionId, access.token);
      for (const guidance of result.guidance) dispatch({ type: 'guidance', guidance });
    } catch (error: unknown) {
      dispatch({ type: 'local-error', error: { code: 'guidance-load-failed', message: errorMessage(error, 'Private guidance could not be loaded.') } });
    }
  }, [access.sessionId, access.token]);

  const refreshTrace = useCallback(async (): Promise<void> => {
    if (!canViewPrivateGuidance(actualRoleRef.current)) return;
    try {
      const result = await fetchSessionTrace(access.sessionId, access.token);
      dispatch({ type: 'trace-replace', steps: result.steps });
    } catch {
      // Ignore gracefully so transient trace fetches never surface as global session errors.
    }
  }, [access.sessionId, access.token]);

  const clearTrace = useCallback((): void => {
    dispatch({ type: 'trace-clear' });
  }, []);

  const refreshCaseDraft = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchCaseDraft(access.sessionId, access.token);
      dispatch({ type: 'case-draft', draft: result.draft });
      dispatch({ type: 'ticket-status', tickets: result.tickets });
    } catch {
      // Ignore gracefully to avoid surfacing transient draft-fetch errors as global alerts.
    }
  }, [access.sessionId, access.token]);

  const updateCaseDraft = useCallback(async (patch: { summary?: string; facts?: CaseFact[]; attemptedSteps?: string[] }): Promise<CaseDraftSnapshot> => {
    const result = await updateCaseDraftApi(access.sessionId, access.token, patch);
    dispatch({ type: 'case-draft', draft: result.draft });
    return result.draft;
  }, [access.sessionId, access.token]);

  const uploadCasePhoto = useCallback(async (file: File, caption: string): Promise<CasePhoto> => {
    const result = await uploadCasePhotoApi(access.sessionId, access.token, file, caption);
    dispatch({ type: 'case-draft', draft: result.draft });
    return result.photo;
  }, [access.sessionId, access.token]);

  const submitCaseDraft = useCallback(async (input?: {
    summary?: string;
    facts?: CaseFact[];
    attemptedSteps?: string[];
    situationId?: string;
    estimatedCostEur?: number;
  }): Promise<CaseSubmitResponse> => {
    const result = await submitCaseDraftApi(access.sessionId, access.token, input);
    dispatch({ type: 'case-draft', draft: result.draft });
    dispatch({ type: 'upsert-guest-ticket', ticket: result.guestTicket });
    return result;
  }, [access.sessionId, access.token]);

  useEffect(() => {
    if (state.connection !== 'connected' || !canViewPrivateGuidance(serverRole) || guidanceLoadAttemptedRef.current) return;
    guidanceLoadAttemptedRef.current = true;
    void refreshGuidance();
  }, [state.connection, serverRole, refreshGuidance]);

  const originalAudible = (() => {
    const snapshot = state.snapshot;
    if (!snapshot || (serverRole !== 'guest' && serverRole !== 'human')) return false;
    return shouldRenderOriginalAudio({
      mode: snapshot.mode,
      listenerRole: serverRole,
      sourceRole: oppositeConversationRole(serverRole),
      originalsEnabled: state.originalsEnabled
    });
  })();

  useEffect(() => {
    vonageRef.current?.setOriginalAudible(originalAudible);
  }, [originalAudible]);

  const dismissError = useCallback((): void => {
    dispatch({ type: 'clear-error' });
  }, []);

  return {
    state,
    sessionId: access.sessionId,
    token: access.token,
    role: serverRole,
    room,
    remoteOriginalStream,
    originalAudible,
    actions: {
      startMicrophone,
      setMuted,
      stopSpeaking,
      endSession,
      changeMode,
      sendTypedText,
      reconnectNow,
      unlockPlayback,
      setOriginalsEnabled,
      refreshGuidance,
      refreshTrace,
      clearTrace,
      refreshCaseDraft,
      updateCaseDraft,
      uploadCasePhoto,
      submitCaseDraft,
      dismissError
    }
  };
}
