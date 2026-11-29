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
export default function Station({ embedded = false, autoTalk: autoTalkProp = false }: { embedded?: boolean; autoTalk?: boolean } = {}) {
  const { tickets: guestTickets } = useStay();
  // Old messages name tickets by their id ("cas-59e8…"): show the number guests know ("C-1042").
  const withRefs = (text: string): string =>
    text.replace(/cas-[0-9a-f]{8,}/g, (id) => {
      const n = guestTickets.data?.tickets.find((x) => x.ticketId === id)?.number;
      return n ? `C-${n}` : id;
    });

  const t = useT();
  const { reservationId } = useStay();
  const { token } = useAuth();
  const [params] = useSearchParams();
  const session = useRef<ReturnType<SessionFactory> | null>(null);
  const [thread, dispatch] = useReducer(threadReducer, []);
  const lastNotice = useRef<string | null>(null);
  const [status, setStatusState] = useState<SessionStatus>({ state: 'connecting' });
  const statusRef = useRef<SessionStatus>(status);
  const setStatus = (st: SessionStatus) => {
    statusRef.current = st;
    setStatusState(st);
  };
  const autoTalk = autoTalkProp || params.get('voice') === '1';
  const [talking, setTalking] = useState(false);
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
        else if (e.type === 'autoStop') setTalking(false);
        else if (e.type === 'proposal') dispatch({ type: 'proposal', proposal: e.proposal });
        else if (e.type === 'notice') {
          const text = tNow(e.notice === 'micDenied' ? 'station.micDenied' : e.notice === 'micLost' ? 'station.micLost' : 'station.textRejected');
          if (lastNotice.current !== text) add(local('system', text)); // one line per problem, not one per tap
          lastNotice.current = text;
          if (e.notice === 'micDenied' || e.notice === 'micLost') setTalking(false);
        } else {
          lastNotice.current = null;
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
  const locale = getLocale(); // useT re-renders on any locale change
  useEffect(() => {
    session.current?.setLanguage(locale);
  }, [locale]);

  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoTalk || !live || autoStarted.current) return;
    autoStarted.current = true;
    talk(true);
    // biome-ignore lint/correctness/useExhaustiveDependencies: start once when the session is live
  }, [autoTalk, live]);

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
    <div className={embedded ? 'flex flex-col' : 'flex flex-1 flex-col'}>
      <header className={embedded ? 'sr-only' : undefined}>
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

      <ol aria-live="polite" aria-label={t('station.thread')} className={`m-0 flex list-none flex-col gap-6 p-0 ${embedded ? 'mt-2' : 'mt-10 flex-1'}`}>
        {thread.map((item) =>
          item.kind === 'proposal' ? (
            <li key={`p:${item.proposal.id}`}>
              <ProposalCard p={item.proposal} base={base} onAnswer={(confirm) => answer(item.proposal.id, confirm)} />
            </li>
          ) : item.message.from === 'system' ? (
            <li key={item.message.id} className="ark-t-mono-11uc py-1 text-center text-[var(--ark-text-subtle)]">
              {withRefs(item.message.text)}
            </li>
          ) : (
            <li key={item.message.id} className={`flex flex-col gap-1 ${item.message.from === 'guest' ? 'items-end text-right' : 'items-start'}`}>
              <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t(`station.author.${item.message.from}`)}</span>
              <p className={`ark-t-display-16 max-w-[85%] ${item.message.final ? '' : 'text-[var(--ark-text-subtle)]'}`}>{withRefs(item.message.text)}</p>
            </li>
          ),
        )}
      </ol>
      <div ref={endRef} />

      {status.state !== 'unavailable' && (
        <div className={embedded ? 'mt-6' : 'sticky bottom-[calc(60px+env(safe-area-inset-bottom))] mt-8 bg-[var(--ark-background)] pt-3 pb-3 sm:bottom-0 sm:pb-6'}>
          <ChatLine placeholder={t('station.placeholder')} disabled={!live} onSubmit={send} onMic={() => talk(!talking)} listening={talking} listeningLabel={t('station.listening')} />
        </div>
      )}
    </div>
  );
}
