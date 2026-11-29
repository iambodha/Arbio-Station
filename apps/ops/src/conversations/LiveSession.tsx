import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ConversationMode } from '@arbio-station/voice-protocol';
import { ErrorState, Loading } from '@arbio-station/ui';
import { buildCaptionRows, type CaptionRow, type ConnectionState } from '@arbio-station/voice-client/lib/sessionReducer';
import { translatedModeAvailable } from '@arbio-station/voice-client/lib/routing';
import { Mic, MicOff, Square } from 'lucide-react';
import { staff } from '../api';
import { voiceSocketUrl } from '../config';
import { useResource } from '../data/useResource';
import { timeOnly } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useOperatorJoin, VoiceJoinError } from '../live/join';
import { useNotices } from '../live/StreamProvider';
import { useVoiceSocket } from '../live/useVoiceSocket';
import { btn, btnPrimary, field, h2, Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { ConversationMeta, TranscriptView } from './Transcript';

const ROLE_KEY: Record<CaptionRow['role'], MessageKey> = {
  guest: 'speaker.guest',
  human: 'speaker.staff',
  operator: 'speaker.operator',
  'arbio-station': 'speaker.station',
  system: 'speaker.system',
};
const KIND_KEY: Record<CaptionRow['kind'], MessageKey> = {
  original: 'caption.original',
  assistant: 'caption.assistant',
  translation: 'caption.translation',
  notice: 'caption.notice',
};
const CONN_KEY: Record<ConnectionState, MessageKey> = {
  idle: 'voice.idle',
  connecting: 'voice.connecting',
  authenticating: 'voice.connecting',
  connected: 'voice.connected',
  reconnecting: 'voice.reconnecting',
  disconnected: 'voice.disconnected',
  closed: 'voice.closed',
};
const MODE_KEY: Record<ConversationMode, MessageKey> = { ai: 'live.modeAi', direct: 'live.modeDirect', translated: 'live.modeTranslated' };

export function joinErrorText(t: T, e: unknown): string {
  if (e instanceof VoiceJoinError) return e.status === 401 || e.status === 403 ? t('live.joinRefused') : t('live.voiceUnavailable', { code: e.code });
  return errorMessage(t, e);
}

function Captions({ rows }: { rows: CaptionRow[] }) {
  const t = useT();
  const loc = useLocale();
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => end.current?.scrollIntoView?.({ block: 'nearest' }), [rows.length]);
  const latest = [...rows].reverse().find((r) => r.final && !r.superseded);
  if (rows.length === 0) return <p className="text-[13px] text-[var(--ark-text-subtle)]">{t('live.noCaptions')}</p>;
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t('live.captions')}>
        {rows.map((r) => (
          <li key={r.id} className={`flex flex-col gap-0.5 ${r.final ? '' : 'opacity-70'}`}>
            <div className="flex items-baseline gap-2 text-[11px] text-[var(--ark-text-subtle)]">
              <span className="font-medium text-[var(--ark-text-default)]">{t(ROLE_KEY[r.role])}</span>
              <span>{t(KIND_KEY[r.kind])}</span>
              <span className="font-mono uppercase">{r.language}</span>
              <time className="font-mono" dateTime={r.timestamp}>{timeOnly(r.timestamp, loc)}</time>
              {!r.final && <span>{t('live.interim')}</span>}
            </div>
            <p className={`m-0 rounded-[10px] px-2.5 py-1.5 text-[13px] leading-[1.45] ${r.role === 'guest' ? 'bg-[var(--ark-background-tint)]' : r.role === 'human' ? 'bg-[color-mix(in_srgb,var(--ark-brand)_35%,transparent)]' : 'border border-[var(--ark-divider)]'}`}>{r.text}</p>
          </li>
        ))}
        <li ref={end} aria-hidden />
      </ol>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {latest ? `${t(ROLE_KEY[latest.role])}: ${latest.text}` : ''}
      </div>
    </>
  );
}

function OriginalAudio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  // biome-ignore lint/a11y/useMediaCaption: live original voice; the captions are shown next to it.
  return <audio ref={ref} autoPlay hidden />;
}

/** /live/:conversationId: watch a live session, take over (direct or translated), hand back. */
export default function LiveSession() {
  const t = useT();
  const { conversationId = '' } = useParams();
  const conv = useResource(() => staff().conversation(conversationId), [conversationId]);
  const active = conv.data?.status === 'active';
  const { join, retry } = useOperatorJoin(conversationId, active);
  const access = join.kind === 'ready' ? join.access : null;
  const socketUrl = access ? voiceSocketUrl(`/api/sessions/${encodeURIComponent(access.voiceSessionId)}/socket`) : '';
  const watcher = useVoiceSocket({ sessionId: access?.voiceSessionId ?? '', token: access?.operatorToken ?? null, socketUrl });
  const snap = watcher.state.snapshot;
  const tookOver = !!snap && snap.mode !== 'ai';
  const [speaking, setSpeaking] = useState(false);
  const speaker = useVoiceSocket({ sessionId: access?.voiceSessionId ?? '', token: speaking && access?.speakerToken ? access.speakerToken : null, socketUrl });
  const [busyMode, setBusyMode] = useState<ConversationMode | null>(null);
  const [reply, setReply] = useState('');
  const rows = useMemo(() => buildCaptionRows(snap?.transcript ?? []), [snap?.transcript]);
  const translatedOk = snap ? translatedModeAvailable(snap.language, snap.humanLanguage) : false;
  const canSpeak = !!access?.speakerToken;
  const mic = speaker.state.microphone;

  useEffect(() => {
    document.title = `${t('nav.live')} · ${t('app.title')}`;
  }, [t]);
  useNotices(
    (ns) => {
      if (ns.some((n) => n.conversationId === conversationId)) void conv.reload();
    },
    () => void conv.reload(),
  );
  // Leaving AI mode connects the speaking seat; handing back (or the session ending) releases it.
  useEffect(() => {
    setSpeaking(tookOver && snap?.status === 'active');
  }, [tookOver, snap?.status]);

  const setMode = async (mode: ConversationMode) => {
    setBusyMode(mode);
    try {
      if (mode === 'ai') await speaker.stopMicrophone();
      await watcher.changeMode(mode);
    } finally {
      setBusyMode(null);
    }
  };

  if (conv.error && !conv.data) return <ErrorState message={errorMessage(t, conv.error)} onRetry={() => void conv.reload()} />;
  if (!conv.data) return <Loading />;
  const c = conv.data;
  const ended = c.status === 'ended' || join.kind === 'ended' || snap?.status === 'ended';

  return (
    <section aria-labelledby="session-title" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--ark-divider-medium)] px-4 py-2.5">
        <Link to="/live" className={btn}>← {t('nav.live')}</Link>
        <h1 id="session-title" className="m-0 text-lg font-medium">{c.guestName ?? t('live.unknownGuest')}</h1>
        <ConversationMeta c={c} />
        {c.ticketIds.map((id, i) => (
          <Link key={id} className="ark-focusable text-[13px] underline underline-offset-4" to={`/t/${encodeURIComponent(id)}`}>{c.ticketIds.length > 1 ? `${t('activity.openTicket')} ${i + 1}` : t('activity.openTicket')}</Link>
        ))}
        <span className="flex-1" />
        {!ended && access && (
          <span role="status" className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ark-text-subtle)]">
            <i aria-hidden className={`inline-block h-2 w-2 rounded-full ${watcher.state.connection === 'connected' ? 'bg-[#3fa66b]' : 'bg-[var(--ark-amber)]'}`} />
            {t(CONN_KEY[watcher.state.connection])}
          </span>
        )}
      </header>

      {ended ? (
        <div className="mx-auto w-full max-w-[760px] overflow-auto px-4 py-6">
          <p className="m-0 mb-4 text-[13px] text-[var(--ark-text-subtle)]">{t('live.endedBody')}</p>
          <TranscriptView conversationId={conversationId} />
        </div>
      ) : join.kind === 'joining' ? (
        <Loading label={t('live.joining')} />
      ) : join.kind === 'error' ? (
        <ErrorState message={joinErrorText(t, join.error)} onRetry={retry} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 min-[1000px]:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-h-0 overflow-auto border-r border-[var(--ark-divider-medium)] px-[18px] py-3.5">
            <h2 className={h2}>{t('live.transcript')}</h2>
            {watcher.state.lastError && (
              <p role="alert" className="m-0 mb-2 text-[13px] text-[var(--ark-red)]">
                {watcher.state.lastError.message}{' '}
                <button type="button" className="underline" onClick={watcher.dismissError}>{t('common.dismiss')}</button>
              </p>
            )}
            {!snap ? <Loading label={t('voice.connecting')} /> : <Captions rows={rows} />}
          </div>
          <aside aria-label={t('live.controls')} className="flex min-h-0 flex-col gap-4 overflow-auto px-[18px] py-3.5">
            <div>
              <h2 className={h2}>{t('live.mode')}</h2>
              <p className="m-0 mb-2 text-[13px]">
                {snap ? t('live.modeNow', { mode: t(MODE_KEY[snap.mode]) }) : t('voice.connecting')}
              </p>
              {snap && (
                <div className="flex flex-col gap-2">
                  {snap.mode === 'ai' ? (
                    <>
                      <button type="button" className={btnPrimary} disabled={!!busyMode} onClick={() => void setMode('direct')}>
                        {busyMode === 'direct' && <Spinner />}
                        {t('live.takeOverDirect')}
                      </button>
                      <button type="button" className={btn} disabled={!!busyMode || !translatedOk} onClick={() => void setMode('translated')} title={translatedOk ? undefined : t('live.translatedSameLanguage')}>
                        {busyMode === 'translated' && <Spinner />}
                        {t('live.takeOverTranslated')}
                      </button>
                      {!translatedOk && <p className="m-0 text-[12px] text-[var(--ark-text-subtle)]">{t('live.translatedSameLanguage')}</p>}
                    </>
                  ) : (
                    <>
                      {snap.mode === 'direct' && translatedOk && (
                        <button type="button" className={btn} disabled={!!busyMode} onClick={() => void setMode('translated')}>{t('live.switchTranslated')}</button>
                      )}
                      {snap.mode === 'translated' && (
                        <button type="button" className={btn} disabled={!!busyMode} onClick={() => void setMode('direct')}>{t('live.switchDirect')}</button>
                      )}
                      <button type="button" className={btnPrimary} disabled={!!busyMode} onClick={() => void setMode('ai')}>
                        {busyMode === 'ai' && <Spinner />}
                        {t('live.handBack')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {tookOver && (
              <div>
                <h2 className={h2}>{t('live.yourVoice')}</h2>
                {!canSpeak ? (
                  <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('live.noSpeakerSeat')}</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    <p className="m-0 text-[12px] text-[var(--ark-text-subtle)]">{t(CONN_KEY[speaker.state.connection])}</p>
                    {mic === 'capturing' || mic === 'muted' ? (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={btn} aria-pressed={mic === 'muted'} onClick={() => speaker.setMuted(mic !== 'muted')}>
                          {mic === 'muted' ? <MicOff size={14} aria-hidden /> : <Mic size={14} aria-hidden />}
                          {mic === 'muted' ? t('live.unmute') : t('live.mute')}
                        </button>
                        <button type="button" className={btn} onClick={speaker.stopSpeaking}>
                          <Square size={13} aria-hidden /> {t('live.stopAudio')}
                        </button>
                      </div>
                    ) : (
                      <button type="button" className={btnPrimary} disabled={speaker.role === null || mic === 'acquiring'} onClick={() => void speaker.startMicrophone()}>
                        <Mic size={14} aria-hidden /> {mic === 'denied' || mic === 'unavailable' ? t('live.micRetry') : t('live.micStart')}
                      </button>
                    )}
                    {(mic === 'capturing' || mic === 'muted') && (
                      <div aria-hidden className="h-1 overflow-hidden rounded bg-[var(--ark-background-tint)]">
                        <i className="block h-full bg-[var(--ark-text-default)]" style={{ width: `${Math.round(speaker.state.inputLevel * 100)}%` }} />
                      </div>
                    )}
                    <p className="m-0 text-[12px] text-[var(--ark-text-subtle)]">{t(`mic.${mic}` as MessageKey)}</p>
                    {snap?.mode === 'direct' && speaker.room?.provider === 'vonage' && <p className="m-0 text-[12px] text-[var(--ark-amber)]">{t('live.vonageUnsupported')}</p>}
                    {speaker.state.lastError && <p role="alert" className="m-0 text-[12px] text-[var(--ark-red)]">{speaker.state.lastError.message}</p>}
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (speaker.sendText(reply)) setReply('');
                      }}
                    >
                      <input className={field} value={reply} onChange={(e) => setReply(e.target.value)} aria-label={t('live.typeReply')} placeholder={t('live.typeReply')} maxLength={2000} />
                      <button type="submit" className={btn} disabled={!reply.trim()}>{t('live.send')}</button>
                    </form>
                    <OriginalAudio stream={speaker.remoteOriginal} />
                  </div>
                )}
              </div>
            )}

            {snap && (
              <div>
                <h2 className={h2}>{t('live.participants')}</h2>
                <ul className="m-0 list-none p-0 text-[13px]">
                  {snap.participants.map((p) => (
                    <li key={p.id} className="flex gap-2">
                      <span>{t(ROLE_KEY[p.role])}</span>
                      <span className="font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{p.language}</span>
                      {p.muted && <span className="text-[var(--ark-text-subtle)]">{t('live.muted')}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {c.summary && (
              <div>
                <h2 className={h2}>{t('transcript.summary')}</h2>
                <p className="m-0 text-[13px]">{c.summary}</p>
              </div>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
