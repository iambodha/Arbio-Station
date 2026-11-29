import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import { getAuth } from '../auth/session';
import { connectLiveStation, type LiveStationSession, type VoiceStatus } from '../clients/voice';
import type { Locale } from '../domain/types';
import { GuestApiError, isNotFound } from '../guest-api/errors';
import { openConversationEventStream } from '../guest-api/events';
import { guestRequest } from '../guest-api/http';
import { invalidateCases } from '../guest-api/queries';
import {
  ensureConversation,
  newConversationRef,
  newTurnDraft,
  sendTurn,
  type TurnDraft,
  type TurnOutcome,
} from '../guest-api/turns';
import { checkPhoto, uploadPhoto } from '../guest-api/upload';
import { getLocale, setLocale, t as tNow, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { ChatLine } from '../ui/ChatLine';
import { parseLocaleCommand } from './station/commands';

type Msg = {
  id: string;
  from: 'guest' | 'station' | 'human' | 'system';
  text: string;
  photoUrl?: string;
  state?: 'sending' | 'sent' | 'pending' | 'failed' | 'not_available';
  sourceTurnId?: string;
  turnId?: string;
};

const RestoredTurnSchema = z.object({
  id: z.string(),
  speaker: z.enum(['guest', 'assistant', 'staff', 'system']),
  text: z.object({ original: z.string() }),
  final: z.boolean().optional(),
  supersededByRevision: z.number().nullable().optional(),
  attachmentIds: z.array(z.string()).optional(),
});

const RestoredTurnPageSchema = z.object({
  data: z.array(RestoredTurnSchema),
  status: z.string().optional(),
  meta: z
    .object({
      nextCursor: z.string().nullable().optional(),
      hasMore: z.boolean().optional(),
    })
    .optional(),
});

type RestoredTurnPage = z.infer<typeof RestoredTurnPageSchema>;

export const stationConversationKey = (stayId: string) => `arbio:station:conv:${stayId}`;

function readStoredConversationId(stayId: string): string | null {
  if (!stayId) return null;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(stationConversationKey(stayId)) : null;
  } catch {
    return null;
  }
}

function writeStoredConversationId(stayId: string, conversationId: string): void {
  if (!stayId || !conversationId) return;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(stationConversationKey(stayId), conversationId);
    }
  } catch {
    /* storage blocked */
  }
}

function clearStoredConversationId(stayId: string): void {
  if (!stayId) return;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(stationConversationKey(stayId));
    }
  } catch {
    /* storage blocked */
  }
}

const tr = (
  translate: typeof tNow,
  key: string,
  fallback: string,
  vars?: Record<string, string | number>,
): string => {
  const val = translate(key, vars);
  return !val || val === key ? fallback : val;
};

const autonym = (l: Locale) => {
  const n = new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l;
  return n.charAt(0).toUpperCase() + n.slice(1);
};

const isClosedOrMissingConversation = (err: unknown): boolean => {
  if (isNotFound(err)) return true;
  if (err instanceof GuestApiError) {
    return err.status === 404 || err.status === 409 || err.type === 'conversation_closed';
  }
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    const type = (err as { type?: unknown }).type;
    return status === 404 || status === 409 || type === 'conversation_closed';
  }
  return false;
};

/** Voice is a transport; all guest turns and replies are owned by central conversations. */
export default function Station() {
  const t = useT();
  const stayCtx = useStay();
  const stayId =
    (stayCtx.stay as { id?: string } | undefined)?.id ??
    stayCtx.stay?.reservationId ??
    stayCtx.reservationId;
  const [params] = useSearchParams();

  const [conversationId, setConversationId] = useState<string | null>(() => readStoredConversationId(stayId));
  const conversation = useRef(newConversationRef(getLocale()));
  if (conversationId && !conversation.current.id) {
    conversation.current.id = conversationId;
  }

  const [messages, setMessages] = useState<Msg[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [uploading, setUploading] = useState(false);
  const [updatesLost, setUpdatesLost] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceStatus>('idle');
  const [voicePrompt, setVoicePrompt] = useState(() => params.get('voice') === '1');

  const voice = useRef<LiveStationSession | null>(null);
  const mounted = useRef(true);
  const systemCounter = useRef(0);
  const seenEventIds = useRef(new Set<string>());
  const seenTurnIds = useRef(new Set<string>());
  const settledSourceTurns = useRef(new Set<string>());
  const confirmedTurns = useRef(new Set<string>());
  const hasConfirmedTurn = useRef(false);

  const saveAndActivateConversation = (nextId: string) => {
    if (!nextId) return;
    conversation.current.id = nextId;
    writeStoredConversationId(stayId, nextId);
    setConversationId((prev) => (prev === nextId ? prev : nextId));
  };

  const resetStoredConversation = () => {
    clearStoredConversationId(stayId);
    conversation.current = newConversationRef(getLocale());
    setConversationId(null);
  };

  const add = (m: Msg) =>
    setMessages((list) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [...list, m]));

  const patch = (id: string, state: Msg['state']) =>
    setMessages((list) => list.map((x) => (x.id === id ? { ...x, state } : x)));

  const collapseAdjacentIdenticalStation = (items: Msg[]): Msg[] => {
    const out: Msg[] = [];
    for (const item of items) {
      const prev = out.at(-1);
      if (
        prev &&
        prev.from === item.from &&
        (item.from === 'station' || item.from === 'human') &&
        prev.text.trim() !== '' &&
        prev.text.trim() === item.text.trim()
      ) {
        out[out.length - 1] = {
          ...prev,
          ...(item.sourceTurnId ? { sourceTurnId: item.sourceTurnId } : {}),
          ...(item.turnId ? { turnId: item.turnId } : {}),
          ...(item.state !== undefined ? { state: item.state } : {}),
        };
      } else {
        out.push(item);
      }
    }
    return out;
  };

  /**
   * BUG-33: Merges `TurnAck.acknowledgement` (`id: ack-${turnId}`) and SSE `response.final`,
   * `clarification.required`, or `approval.required` referencing `sourceTurnId === turnId`
   * (or identical text right after `ack-${turnId}` / preceding station message) in place,
   * and deduplicates by `turnId` on reconnect.
   */
  const upsertAssistantReply = (input: {
    fallbackId: string;
    text: string;
    sourceTurnId?: string | undefined;
    turnId?: string | undefined;
    from?: 'station' | 'human';
    state?: Msg['state'];
  }) => {
    const normalized = input.text.trim();
    if (!normalized) return;
    const author = input.from ?? 'station';

    setMessages((list) => {
      // 1. Exact turnId match (e.g. SSE replay after GET /turns or reconnect)
      if (input.turnId) {
        const turnIdx = list.findIndex(
          (x) => x.id === input.turnId || x.id === `reply-${input.turnId}` || x.turnId === input.turnId,
        );
        if (turnIdx >= 0) {
          return collapseAdjacentIdenticalStation(
            list.map((x, i) =>
              i === turnIdx
                ? {
                    ...x,
                    from: author,
                    text: input.text,
                    turnId: input.turnId,
                    ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
                    ...(input.state !== undefined ? { state: input.state } : {}),
                  }
                : x,
            ),
          );
        }
      }

      // 2. Match ack-${sourceTurnId} or any message already linked to the same sourceTurnId
      if (input.sourceTurnId) {
        const ackId = `ack-${input.sourceTurnId}`;
        const srcIdx = list.findIndex((x) => x.id === ackId || x.sourceTurnId === input.sourceTurnId);
        if (srcIdx >= 0) {
          return collapseAdjacentIdenticalStation(
            list.map((x, i) =>
              i === srcIdx
                ? {
                    ...x,
                    from: author,
                    text: input.text,
                    sourceTurnId: input.sourceTurnId,
                    ...(input.turnId ? { turnId: input.turnId } : {}),
                    ...(input.state !== undefined ? { state: input.state } : {}),
                  }
                : x,
            ),
          );
        }
      }

      // 3. Match fallbackId directly
      const idIdx = list.findIndex((x) => x.id === input.fallbackId);
      if (idIdx >= 0) {
        return collapseAdjacentIdenticalStation(
          list.map((x, i) =>
            i === idIdx
              ? {
                  ...x,
                  from: author,
                  text: input.text,
                  ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
                  ...(input.turnId ? { turnId: input.turnId } : {}),
                  ...(input.state !== undefined ? { state: input.state } : {}),
                }
              : x,
          ),
        );
      }

      // 4. Match identical text right after `ack-*` or the trailing assistant bubble
      for (let i = list.length - 1; i >= 0; i--) {
        const candidate = list[i]!;
        if (candidate.from === 'system') continue;
        if (candidate.from === 'guest') break;
        if (candidate.from === author && candidate.text.trim() === normalized) {
          return list.map((x, idx) =>
            idx === i
              ? {
                  ...x,
                  ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
                  ...(input.turnId ? { turnId: input.turnId } : {}),
                  ...(input.state !== undefined ? { state: input.state } : {}),
                }
              : x,
          );
        }
        break;
      }

      return [
        ...list,
        {
          id: input.fallbackId,
          from: author,
          text: input.text,
          ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
          ...(input.turnId ? { turnId: input.turnId } : {}),
          ...(input.state !== undefined ? { state: input.state } : {}),
        },
      ];
    });
  };

  const system = (text: string) =>
    setMessages((list) => {
      const last = list.at(-1);
      if (last?.from === 'system' && last.text === text) return list;
      return [...list, { id: `system-${Date.now()}-${++systemCounter.current}`, from: 'system', text }];
    });

  const switchTo = (l: Locale) => {
    setLocale(l);
    voice.current?.setLanguage(l);
    system(tr(tNow, 'station.langSwitched', `Language switched to ${autonym(l)}`, { lang: autonym(l) }));
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void voice.current?.stop();
      voice.current = null;
    };
  }, []);

  // BUG-07: Restore prior persisted turns when sessionStorage holds a conversationId for this stay.
  const restoredForRef = useRef<string | null>(null);
  useEffect(() => {
    const stored = readStoredConversationId(stayId);
    if (!stored || restoredForRef.current === `${stayId}:${stored}`) return;
    conversation.current.id = stored;
    setConversationId(stored);

    const ctl = new AbortController();
    void (async () => {
      try {
        const loaded: z.infer<typeof RestoredTurnSchema>[] = [];
        let cursor: string | null = null;
        for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
          const page: RestoredTurnPage = await guestRequest('listTurns', RestoredTurnPageSchema, {
            params: { conversationId: stored },
            query: { limit: 100, ...(cursor ? { cursor } : {}) },
            signal: ctl.signal,
          });
          if (page.status === 'ended' || page.status === 'closed') {
            if (!ctl.signal.aborted && mounted.current) resetStoredConversation();
            return;
          }
          loaded.push(...page.data);
          if (!page.meta?.hasMore || !page.meta.nextCursor) break;
          cursor = page.meta.nextCursor;
        }
        if (ctl.signal.aborted || !mounted.current) return;
        // StrictMode aborts the first mount effect and starts it again. Only completed loads
        // count as restored; marking the aborted attempt here used to erase chat on reload.
        restoredForRef.current = `${stayId}:${stored}`;

        const restoredMsgs: Msg[] = [];
        for (const item of loaded) {
          if (item.final === false || item.supersededByRevision != null) continue;
          seenTurnIds.current.add(item.id);
          if (item.speaker === 'assistant' || item.speaker === 'staff') {
            hasConfirmedTurn.current = true;
          }
          const from: Msg['from'] =
            item.speaker === 'guest'
              ? 'guest'
              : item.speaker === 'staff'
                ? 'human'
                : item.speaker === 'system'
                  ? 'system'
                  : 'station';
          restoredMsgs.push({
            id: item.id,
            turnId: item.id,
            from,
            text: item.text.original,
            ...(from === 'guest' ? { state: 'sent' as const } : {}),
          });
        }

        setMessages((existing) => {
          if (existing.length === 0) return restoredMsgs;
          const existingKeys = new Set<string>();
          for (const m of existing) {
            existingKeys.add(m.id);
            if (m.turnId) existingKeys.add(m.turnId);
          }
          const prefix = restoredMsgs.filter((m) => !existingKeys.has(m.id));
          return [...prefix, ...existing];
        });
      } catch (err) {
        if (ctl.signal.aborted || !mounted.current) return;
        if (isClosedOrMissingConversation(err)) {
          resetStoredConversation();
        }
      }
    })();

    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per stay's stored conversation on mount
  }, [stayId]);

  // Live SSE event stream for the active conversation
  useEffect(() => {
    if (!conversationId) return;
    const ctl = new AbortController();
    void (async () => {
      try {
        for await (const frame of openConversationEventStream(conversationId, {
          signal: ctl.signal,
          onLive: (live) => {
            if (mounted.current) setUpdatesLost(!live);
          },
        })) {
          if (ctl.signal.aborted || !mounted.current) return;
          if (frame.id) {
            if (seenEventIds.current.has(frame.id)) continue;
            seenEventIds.current.add(frame.id);
          }

          const rawType = (frame as { type: string }).type;
          if (rawType === 'case.created') {
            hasConfirmedTurn.current = true;
            void invalidateCases();
            continue;
          }

          switch (frame.type) {
            case 'turn.accepted': {
              seenTurnIds.current.add(frame.data.turnId);
              patch(frame.data.turnId, 'sent');
              if (frame.data.caseIds.length > 0) {
                confirmedTurns.current.add(frame.data.turnId);
                hasConfirmedTurn.current = true;
                void invalidateCases();
              }
              break;
            }
            case 'case.linked':
            case 'case.updated': {
              hasConfirmedTurn.current = true;
              void invalidateCases();
              break;
            }
            case 'response.final': {
              const srcId = frame.data.sourceTurnId;
              if (srcId) {
                settledSourceTurns.current.add(srcId);
                confirmedTurns.current.add(srcId);
              }
              seenTurnIds.current.add(frame.data.turnId);
              hasConfirmedTurn.current = true;
              upsertAssistantReply({
                fallbackId: srcId ? `ack-${srcId}` : `reply-${frame.data.turnId}`,
                text: frame.data.text,
                sourceTurnId: srcId,
                turnId: frame.data.turnId,
              });
              break;
            }
            case 'clarification.required': {
              const srcId = (frame.data as { sourceTurnId?: string }).sourceTurnId ?? frame.data.turnId;
              if (srcId) {
                settledSourceTurns.current.add(srcId);
                confirmedTurns.current.add(srcId);
              }
              seenTurnIds.current.add(frame.data.turnId);
              hasConfirmedTurn.current = true;
              upsertAssistantReply({
                fallbackId: srcId ? `ack-${srcId}` : `clarify-${frame.data.turnId}`,
                text: frame.data.question,
                sourceTurnId: srcId,
                turnId: frame.data.turnId,
              });
              break;
            }
            case 'approval.required': {
              const srcId = (frame.data as { sourceTurnId?: string }).sourceTurnId;
              if (srcId) {
                settledSourceTurns.current.add(srcId);
                confirmedTurns.current.add(srcId);
              }
              hasConfirmedTurn.current = true;
              upsertAssistantReply({
                fallbackId: srcId ? `ack-${srcId}` : `approval-${frame.data.actionId}`,
                text: frame.data.guestSummary,
                sourceTurnId: srcId,
              });
              break;
            }
            case 'handoff.required': {
              if (frame.data.sourceTurnId) confirmedTurns.current.add(frame.data.sourceTurnId);
              hasConfirmedTurn.current = true;
              upsertAssistantReply({
                fallbackId: `event-${frame.id}`,
                text: frame.data.guestMessage,
              });
              break;
            }
            case 'run.failed': {
              if (frame.data.guestMessage) {
                upsertAssistantReply({
                  fallbackId: `event-${frame.id}`,
                  text: frame.data.guestMessage,
                  state: 'pending',
                });
              } else {
                // BUG-33: When guestMessage is null AFTER case.created/case.linked/response.final
                // (or an accepted TurnAck) already confirmed the turn, do NOT append a false
                // "Not confirmed yet" bubble!
                const alreadyConfirmed =
                  (frame.data.sourceTurnId ? confirmedTurns.current.has(frame.data.sourceTurnId) : false) ||
                  hasConfirmedTurn.current;
                if (!alreadyConfirmed) {
                  upsertAssistantReply({
                    fallbackId: `event-${frame.id}`,
                    text: tr(tNow, 'station.msg.pending', 'Not confirmed yet.'),
                    state: 'pending',
                  });
                }
              }
              break;
            }
            case 'conversation.ended': {
              clearStoredConversationId(stayId);
              if (conversation.current.id === conversationId) {
                conversation.current = newConversationRef(getLocale());
              }
              break;
            }
            default:
              break;
          }
        }
      } catch (err) {
        if (ctl.signal.aborted || !mounted.current) return;
        if (isClosedOrMissingConversation(err)) {
          resetStoredConversation();
          return;
        }
        setUpdatesLost(true);
      }
    })();
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by active conversationId
  }, [conversationId, stayId]);

  const showOutcome = (id: string, outcome: TurnOutcome) => {
    patch(
      id,
      outcome.kind === 'accepted'
        ? outcome.ack.processing === 'failed'
          ? 'pending'
          : 'sent'
        : outcome.kind === 'pending'
          ? 'pending'
          : outcome.kind === 'not_available'
            ? 'not_available'
            : 'failed',
    );
    if (outcome.kind === 'accepted') {
      saveAndActivateConversation(outcome.ack.conversationId);
      if (outcome.ack.caseIds && outcome.ack.caseIds.length > 0) {
        confirmedTurns.current.add(id);
        hasConfirmedTurn.current = true;
        void invalidateCases();
      }
      if (outcome.ack.processing !== 'failed' && outcome.ack.acknowledgement?.text) {
        confirmedTurns.current.add(id);
        hasConfirmedTurn.current = true;
      }
      if (outcome.ack.acknowledgement?.text && !settledSourceTurns.current.has(id)) {
        upsertAssistantReply({
          fallbackId: `ack-${id}`,
          text: outcome.ack.acknowledgement.text,
          sourceTurnId: id,
        });
      }
    } else if (conversation.current.id) {
      saveAndActivateConversation(conversation.current.id);
    }
  };

  const submitWithClosedRecovery = async (draft: TurnDraft): Promise<TurnOutcome> => {
    const hadStoredId = conversation.current.id;
    const first = await sendTurn(conversation.current, draft);
    if (first.kind === 'failed' && hadStoredId && isClosedOrMissingConversation(first.error)) {
      resetStoredConversation();
      return sendTurn(conversation.current, draft);
    }
    return first;
  };

  const toggleVoice = async (opts?: { autoFromParam?: boolean }) => {
    if (voiceState === 'connecting') return;
    if (voiceState === 'listening') {
      voice.current?.stopTalking();
      setVoiceState('muted');
      return;
    }
    if (voice.current && voiceState === 'muted') {
      const ok = await voice.current.startTalking();
      if (!mounted.current) return;
      if (ok) {
        setVoicePrompt(false);
        setVoiceState('listening');
      }
      return;
    }

    setVoiceState('connecting');
    void voice.current?.stop();
    voice.current = null;

    let sessionRef: LiveStationSession | null = null;
    const session = await connectLiveStation({
      token: getAuth().token ?? undefined,
      language: getLocale(),
      conversationId: conversationId ?? conversation.current.id ?? undefined,
      reservationId: stayId,
      onStatusChange: (next) => {
        if (!mounted.current) return;
        if (sessionRef && voice.current !== sessionRef) return;
        if (next === 'listening') setVoicePrompt(false);
        if (opts?.autoFromParam && next === 'failed') {
          // Auto-start from ?voice=1 may be blocked by browser gesture policy: keep the tap-to-speak prompt ready.
          setVoicePrompt(true);
          setVoiceState('idle');
          return;
        }
        setVoiceState(next);
      },
      onConversationId: (linkedId) => {
        if (mounted.current) saveAndActivateConversation(linkedId);
      },
      onNotice: (notice) => {
        if (!mounted.current) return;
        if (sessionRef && voice.current !== sessionRef) return;
        if (opts?.autoFromParam && notice === 'micDenied') {
          setVoicePrompt(true);
          setVoiceState('idle');
          return;
        }
        setVoiceState('failed');
        void sessionRef?.stop();
        if (voice.current === sessionRef) voice.current = null;
        system(
          notice === 'micDenied'
            ? tr(tNow, 'station.micDenied', "We can't use your microphone. Allow it in your browser, or type instead.")
            : tr(tNow, 'station.voiceLost', 'Live voice stopped. You can keep writing.'),
        );
      },
      onMessage: (m) => {
        if (!mounted.current) return;
        if (sessionRef && voice.current !== sessionRef) return;
        if (m.id.startsWith('station-unavailable-')) return;
          // Central SSE owns assistant captions for linked sessions. Gemini's spoken rendering
          // has a different transcript id (and punctuation), so displaying it too duplicates
          // the same answer even though the audio is played only once.
          if (m.from === 'station' && sessionRef?.conversationId) return;
        if (m.from === 'station' || m.from === 'human') {
          upsertAssistantReply({
            fallbackId: `voice-${m.id}`,
            text: m.text,
            from: m.from,
          });
        } else {
          add({
            id: `voice-${m.id}`,
            from: m.from,
            text: m.text,
            ...(m.from === 'guest' ? { state: m.final ? 'sent' : 'sending' } : {}),
          });
        }
      },
    });
    sessionRef = session;

    if (!mounted.current) {
      await session.stop();
      return;
    }

    if (session.status === 'listening') {
      voice.current = session;
      setVoicePrompt(false);
      setVoiceState('listening');
    } else {
      await session.stop();
      voice.current = null;
      if (opts?.autoFromParam) {
        setVoicePrompt(true);
        setVoiceState('idle');
      } else {
        setVoiceState('failed');
      }
    }
  };

  const send = (text: string) => {
    const l = parseLocaleCommand(text);
    if (l) {
      switchTo(l);
      return;
    }
    const draft = newTurnDraft({ text });
    seenTurnIds.current.add(draft.turnId);
    add({ id: draft.turnId, turnId: draft.turnId, from: 'guest', text, state: 'sending' });
    void submitWithClosedRecovery(draft).then((outcome) => {
      if (mounted.current) showOutcome(draft.turnId, outcome);
    });
  };

  useEffect(() => {
    const q = params.get('q')?.trim();
    if (q) send(q);
    if (params.get('voice') === '1') {
      setVoicePrompt(true);
      void toggleVoice({ autoFromParam: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ?q= and ?voice=1 are consumed once when the screen opens
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const onPhoto = async (file: File | undefined) => {
    if (!file || uploading) return;
    const problem = checkPhoto(file);
    if (problem) {
      system(
        problem === 'type'
          ? tr(tNow, 'station.photo.type', 'Unsupported photo format. Use JPEG, PNG, WebP, or HEIC.')
          : tr(tNow, 'station.photo.size', 'This photo is too large (max 10 MB).'),
      );
      return;
    }
    setUploading(true);
    try {
      let convId: string;
      try {
        convId = await ensureConversation(conversation.current);
      } catch (err) {
        if (conversation.current.id && isClosedOrMissingConversation(err)) {
          resetStoredConversation();
          convId = await ensureConversation(conversation.current);
        } else {
          throw err;
        }
      }
      saveAndActivateConversation(convId);
      const attachmentId = await uploadPhoto(convId, file);
      const url = URL.createObjectURL(file);
      // BUG-07: Send non-empty text '[Photo]' so SubmitTurnRequestSchema (min(1)) accepts photo-only turns.
      const draft = newTurnDraft({ text: '[Photo]', attachmentIds: [attachmentId] });
      seenTurnIds.current.add(draft.turnId);
      add({ id: draft.turnId, turnId: draft.turnId, from: 'guest', text: '', photoUrl: url, state: 'sending' });
      const outcome = await submitWithClosedRecovery(draft);
      if (mounted.current) showOutcome(draft.turnId, outcome);
    } catch {
      if (mounted.current) {
        system(tr(tNow, 'station.photo.error', "We couldn't upload that photo. Please try again."));
      }
    } finally {
      if (mounted.current) setUploading(false);
    }
  };

  const voiceStatusLine =
    voiceState === 'connecting'
      ? tr(t, 'station.connecting', 'Connecting…')
      : voiceState === 'listening'
        ? tr(t, 'station.voice.listening', 'Listening — speak naturally')
        : voiceState === 'muted'
          ? tr(t, 'station.voice.paused', 'Microphone paused')
          : null;

  return (
    <div className="flex flex-1 flex-col">
      <header>
        <h1 className="ark-t-display-40">{tr(t, 'station.title', 'Talk to Station')}</h1>
        <p className="ark-t-display-14 mt-3 text-[var(--ark-text-subtle)]">
          {tr(t, 'station.intro', "Station is Arbio's AI assistant. Ask for a person any time.")}
        </p>
        {voicePrompt && voiceState !== 'listening' && voiceState !== 'connecting' && (
          <div className="mt-4 flex items-center gap-3">
            <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">
              {tr(t, 'station.voicePrompt', 'Tap to start speaking with Station.')}
            </p>
          </div>
        )}
        {voiceState === 'failed' && (
          <p role="status" className="font-mono text-[11px] uppercase tracking-wider mt-3 text-[var(--ark-text-subtle)]">
            {tr(t, 'station.unavailable.no_voice', "Live Station isn't available right now.")}
          </p>
        )}
        {updatesLost && (
          <p role="status" className="font-mono text-[11px] uppercase tracking-wider mt-2 text-[var(--ark-text-subtle)]">
            {tr(t, 'station.updatesLost', 'Reply updates are disconnected. We are trying to reconnect.')}
          </p>
        )}
      </header>

      <ol aria-live="polite" className="m-0 mt-10 flex flex-1 list-none flex-col gap-6 p-0">
        {messages.map((m) =>
          m.from === 'system' ? (
            <li key={m.id} className="font-mono text-[11px] uppercase tracking-wider py-1 text-center text-[var(--ark-text-subtle)]">
              {m.text}
            </li>
          ) : (
            <li key={m.id} className={`flex flex-col gap-1 ${m.from === 'guest' ? 'items-end text-right' : 'items-start'}`}>
              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--ark-text-subtle)]">
                {m.from === 'guest'
                  ? tr(t, 'station.author.guest', 'You')
                  : m.from === 'human'
                    ? tr(t, 'station.author.team', 'Arbio guest team')
                    : tr(t, 'station.author.station', 'Station (AI)')}
                {m.state === 'sending' ? ` · ${tr(t, 'station.msg.sending', 'Sending…')}` : null}
                {m.state === 'pending' ? ` · ${tr(t, 'station.msg.pending', 'Not confirmed yet.')}` : null}
                {m.state === 'not_available' ? ` · ${tr(t, 'station.msg.notYet', "Writing here isn't available yet. Not sent.")}` : null}
                {m.state === 'failed' ? ` · ${tr(t, 'station.msg.failed', 'Not sent.')}` : null}
              </span>
              {m.photoUrl && (
                <img
                  src={m.photoUrl}
                  alt={tr(t, 'station.photo', 'Attached photo')}
                  className="max-h-48 max-w-[70%] rounded-sm object-cover"
                />
              )}
              {m.text && <p className="ark-t-display-16 max-w-[85%]">{m.text}</p>}
            </li>
          ),
        )}
      </ol>
      <div ref={endRef} />

      <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] mt-8 bg-[var(--ark-background)] pt-3 pb-3 sm:bottom-0 sm:pb-6">
        {voiceStatusLine && (
          <p role="status" className="mb-2 font-mono text-[11px] uppercase tracking-wider text-[var(--ark-text-subtle)]">
            {voiceStatusLine}
          </p>
        )}
        <ChatLine
          placeholder={tr(t, 'station.placeholder', 'Write to Station…')}
          onSubmit={send}
          onMic={() => {
            void toggleVoice();
          }}
          micActive={voiceState === 'listening'}
          micConnecting={voiceState === 'connecting'}
          onPhoto={() => fileRef.current?.click()}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            void onPhoto(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
