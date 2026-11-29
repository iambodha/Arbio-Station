import { StatusDot, TextLink } from '@arbio-station/ui';
import { useEffect, useReducer, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/session';
import { type ChatMessage, type SessionStatus, StationSession, type StationEvent } from '../clients/voice';
import { getLocale, type Locale, setLocale, t as tNow, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { ChatLine } from '../ui/ChatLine';
import { parseLocaleCommand } from './station/commands';
import { ProposalCard } from './station/ProposalCard';
import { threadReducer } from './station/thread';

let localId = 0;
const local = (from: ChatMessage['from'], text: string): ChatMessage => ({ id: `local-${++localId}`, from, text, at: new Date().toISOString(), final: true });
const autonym = (l: Locale) => {
  const n = new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l;
  return n.charAt(0).toUpperCase() + n.slice(1);
};

export type SessionFactory = (o: ConstructorParameters<typeof StationSession>[0]) => Pick<
  StationSession,
  'start' | 'stop' | 'sendText' | 'answerProposal' | 'setLanguage' | 'startTalking' | 'stopTalking'
>;
let createSession: SessionFactory = (o) => new StationSession(o);
/** Tests replace the session (no network, no audio). */
export function setSessionFactory(f: SessionFactory): void {
  createSession = f;
}

/** Talk to Station: typed and push-to-talk turns in one thread, with the confirm-before-ticket card. */
export default function Station() {
  const t = useT();
  const { reservationId } = useStay();
  const { token } = useAuth();
  const [params] = useSearchParams();
  const session = useRef<ReturnType<SessionFactory> | null>(null);
  const [thread, dispatch] = useReducer(threadReducer, []);
  const [status, setStatusState] = useState<SessionStatus>({ state: 'connecting' });
  const statusRef = useRef<SessionStatus>(status);
  const setStatus = (st: SessionStatus) => {
    statusRef.current = st;
    setStatusState(st);
  };
  const [voiceMode, setVoiceMode] = useState(params.get('voice') === '1');
  const [talking, setTalking] = useState(false);
  const holdRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const base = `/s/${reservationId}`;
  const live = status.state === 'live';

  const add = (m: ChatMessage) => dispatch({ type: 'message', message: m });
  // After setLocale, so the confirmation is already in the new language.
  const switchTo = (l: Locale) => {
    setLocale(l);
    add(local('system', tNow('station.langSwitched', { lang: autonym(l) })));
  };
  const send = (text: string) => {
    const l = parseLocaleCommand(text);
    add(local('guest', text)); // shown at once; the session's echo of typed text is skipped
    if (l) return switchTo(l);
    if (!session.current?.sendText(text)) add(local('system', tNow('station.notSent')));
  };

  useEffect(() => {
    if (!token) return;
    let gone = false;
    const s = createSession({
      guestToken: token,
      locale: getLocale(),
      onEvent: (e: StationEvent) => {
        if (gone) return;
        if (e.type === 'status') setStatus(e.status);
        else if (e.type === 'proposal') dispatch({ type: 'proposal', proposal: e.proposal });
        else if (e.type === 'notice') {
          add(local('system', tNow(e.notice === 'micDenied' ? 'station.micDenied' : 'station.textRejected')));
          if (e.notice === 'micDenied') {
            setTalking(false);
            setVoiceMode(false);
          }
        } else {
          add(e.message);
          const l = e.message.from === 'guest' && e.message.final ? parseLocaleCommand(e.message.text) : null; // spoken "switch to Italian"
          if (l && l !== getLocale()) switchTo(l);
        }
      },
    });
    session.current = s;
    void s.start().then(() => {
      const q = params.get('q')?.trim();
      if (!gone && q && s === session.current && statusRef.current.state === 'live') send(q);
    });
    return () => {
      gone = true;
      void s.stop();
      session.current = null;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: one session per visit; ?q= is read once
  }, [token]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [thread.length]);
  useEffect(() => {
    if (voiceMode && live) holdRef.current?.focus();
  }, [voiceMode, live]);
  const locale = getLocale(); // useT re-renders on any locale change
  useEffect(() => {
    session.current?.setLanguage(locale);
  }, [locale]);

  const talk = (on: boolean) => {
    if (on === talking) return;
    setTalking(on);
    if (on) session.current?.startTalking();
    else session.current?.stopTalking();
  };
  const answer = (proposalId: string, confirm: boolean) => {
    dispatch({ type: 'answering', proposalId });
    if (!session.current?.answerProposal(proposalId, confirm)) dispatch({ type: 'answerFailed', proposalId });
  };

  return (
    <div className="flex flex-1 flex-col">
      <header>
        <h1 className="ark-t-display-40">{t('station.title')}</h1>
        <p className="ark-t-display-14 mt-3 text-[var(--ark-text-subtle)]">{t('station.intro')}</p>
        <p role="status" className="ark-t-mono-11uc mt-3 flex items-center gap-2 text-[var(--ark-text-subtle)]">
          {status.state === 'connecting' && t('station.connecting')}
          {status.state === 'live' && (
            <>
              <StatusDot tone="ink" />
              {t('station.live')}
            </>
          )}
          {status.state === 'reconnecting' && (
            <>
              <StatusDot tone="amber" halo />
              {t('station.reconnecting')}
            </>
          )}
        </p>
      </header>

      {status.state === 'unavailable' && (
        <section role="alert" className="mt-8 flex flex-col gap-3 border-l-[1.5px] border-[var(--ark-text-default)] pl-4">
          <p className="ark-t-display-18">{t(`station.unavailable.${status.reason}`)}</p>
          <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('station.unavailable.instead')}</p>
          <p className="ark-t-display-16 flex flex-wrap gap-x-6 gap-y-2">
            <TextLink to={`${base}/issues/new`}>{t('station.unavailable.report')}</TextLink>
            <TextLink to={`${base}/requests`}>{t('station.unavailable.requests')}</TextLink>
            <TextLink to={`${base}/emergency`} className="text-red">
              {t('shell.emergency')}
            </TextLink>
          </p>
        </section>
      )}

      <ol aria-live="polite" aria-label={t('station.thread')} className="m-0 mt-10 flex flex-1 list-none flex-col gap-6 p-0">
        {thread.map((item) =>
          item.kind === 'proposal' ? (
            <li key={`p:${item.proposal.id}`}>
              <ProposalCard p={item.proposal} base={base} onAnswer={(confirm) => answer(item.proposal.id, confirm)} />
            </li>
          ) : item.message.from === 'system' ? (
            <li key={item.message.id} className="ark-t-mono-11uc py-1 text-center text-[var(--ark-text-subtle)]">
              {item.message.text}
            </li>
          ) : (
            <li key={item.message.id} className={`flex flex-col gap-1 ${item.message.from === 'guest' ? 'items-end text-right' : 'items-start'}`}>
              <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t(`station.author.${item.message.from}`)}</span>
              <p className={`ark-t-display-16 max-w-[85%] ${item.message.final ? '' : 'text-[var(--ark-text-subtle)]'}`}>{item.message.text}</p>
            </li>
          ),
        )}
      </ol>
      <div ref={endRef} />

      {status.state !== 'unavailable' && (
        <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] mt-8 bg-[var(--ark-background)] pt-3 pb-3 sm:bottom-0 sm:pb-6">
          {voiceMode && (
            <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
              <button
                ref={holdRef}
                type="button"
                aria-pressed={talking}
                disabled={!live}
                className="ark-btn ark-btn-primary ark-btn-pill ark-focusable touch-none select-none disabled:opacity-40"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  talk(true);
                }}
                onPointerUp={() => talk(false)}
                onPointerCancel={() => talk(false)}
                onBlur={() => talk(false)}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    if (!e.repeat) talk(true);
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    talk(false);
                  }
                }}
                onContextMenu={(e) => e.preventDefault()}
              >
                {talking && <StatusDot tone="amber" halo className="mr-2" />}
                {talking ? t('station.listening') : t('station.hold')}
              </button>
              <TextLink
                muted
                onClick={() => {
                  talk(false);
                  setVoiceMode(false);
                }}
              >
                {t('station.typeInstead')}
              </TextLink>
            </div>
          )}
          <ChatLine placeholder={t('station.placeholder')} disabled={!live} onSubmit={send} onMic={() => setVoiceMode((v) => !v)} />
        </div>
      )}
    </div>
  );
}
