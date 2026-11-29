import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useStay } from '../StayContext';
import { clients } from '../clients';
import { createVoiceClient, type ChatMessage, type VoiceClient } from '../clients/voice';
import { now } from '../domain/clock';
import type { Locale } from '../domain/types';
import { getLocale, setLocale, t as tNow, useT } from '../i18n/i18n';
import { ChatLine } from '../ui/ChatLine';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { parseLocaleCommand } from './station/commands';

let localId = 0;
const local = (m: Omit<ChatMessage, 'id' | 'at' | 'final'>): ChatMessage => ({ ...m, id: `local-${++localId}`, at: now().toISOString(), final: true });
const autonym = (l: Locale) => { const n = new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l; return n.charAt(0).toUpperCase() + n.slice(1); };
const isDemo = (params: URLSearchParams) => { if (params.get('demo') === '1') return true; try { return sessionStorage.getItem('guest.demo') === '1'; } catch { return false; } };

/** Talk to Station: one thread for typed and push-to-talk turns. AI turns are always labelled "Station (AI)". */
export default function Station() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const [params] = useSearchParams();
  const voice = useRef<VoiceClient | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<'connecting' | 'live' | 'demo' | 'unavailable'>('connecting');
  const [voiceMode, setVoiceMode] = useState(params.get('voice') === '1');
  const [talking, setTalking] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const holdRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const add = (m: ChatMessage) => setMessages(list => {
    const i = list.findIndex(x => x.id === m.id);
    return i < 0 ? [...list, m] : list.with(i, m);
  });
  // After setLocale, so the confirmation is already in the new language.
  const switchTo = (l: Locale) => { setLocale(l); add(local({ from: 'system', text: tNow('station.langSwitched', { lang: autonym(l) }) })); };

  const started = useRef(false);
  const queued = useRef<string[]>([]); // typed while connecting: flushed after start()
  const send = (text: string) => {
    add(local({ from: 'guest', text })); // optimistic: typed text shows at once; the live session's echo is skipped
    const l = parseLocaleCommand(text);
    if (l) switchTo(l); else if (!started.current) queued.current.push(text); else voice.current?.sendText(text);
  };

  useEffect(() => {
    const v = createVoiceClient(n => {
      if (n === 'centralUnavailable') {
        setStatus('unavailable'); setTalking(false); setVoiceMode(false);
        return; // The client supplies the localized, truthful system chat line.
      }
      add(local({ from: 'system', text: tNow(n === 'micDenied' ? 'station.micDenied' : 'station.voiceLost') }));
      if (n === 'micDenied') { setTalking(false); setVoiceMode(false); } else setStatus('demo');
    });
    voice.current = v;
    let gone = false;
    const off = v.onMessage(m => {
      add(m);
      const l = m.from === 'guest' && m.final ? parseLocaleCommand(m.text) : null; // spoken "switch to Italian"
      if (l && l !== getLocale()) switchTo(l);
    });
    void v.start({ locale: getLocale(), unitId: stay.unitId, reservationId }).then(() => {
      if (gone) return;
      started.current = true;
      queued.current.splice(0).forEach(x => v.sendText(x));
      setStatus(v.available === false ? 'unavailable' : v.live ? 'live' : 'demo');
      if (v.live && isDemo(params)) console.info('[station] human join link:', v.humanLink); // carries a token: demo only
      const q = params.get('q')?.trim();
      if (q) send(q);
    });
    return () => { gone = true; off(); void v.stop(); voice.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one session per visit; ?q= is read once on load
  }, [stay.unitId, reservationId]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages.length]); // block body: newer Chromium returns a Promise
  useEffect(() => { if (voiceMode) holdRef.current?.focus(); }, [voiceMode]);
  const locale = getLocale(); // useT re-renders on any locale change (command, Settings or sidebar)
  useEffect(() => { voice.current?.setLanguage(locale); }, [locale]);

  const talk = (on: boolean) => {
    if (on === talking) return;
    setTalking(on);
    if (on) voice.current?.startTalking(); else voice.current?.stopTalking();
  };

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    try { add(local({ from: 'guest', text: '', photo: await clients.upload.upload(file) })); }
    catch { add(local({ from: 'system', text: tNow('station.photoError') })); }
  };

  const humanLink = status === 'live' && isDemo(params) ? voice.current?.humanLink : undefined;
  const label = (m: ChatMessage) =>
    m.from === 'guest' ? t('station.you') : m.from === 'station' ? t('station.author.ai') : m.author ?? t('station.author.team');

  return (
    <div className="flex flex-1 flex-col">
      <header>
        <h1 className="ark-t-display-40">{t('station.title')}</h1>
        <p className="ark-t-display-14 mt-3 text-[var(--ark-text-subtle)]">{t('station.intro')}</p>
        <p className="ark-t-mono-11uc mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[var(--ark-text-subtle)]">
          {status === 'connecting' && <span role="status">{t('station.connecting')}</span>}
          {status === 'demo' && <span>{t('station.demoVoice')}</span>}
          {status === 'unavailable' && <span role="status">{t('station.unavailable')}</span>}
          {humanLink && (
            <TextLink muted onClick={() => { void navigator.clipboard?.writeText(humanLink).then(() => setCopied(true)); }}>
              {copied ? t('station.copied') : t('station.humanLink')}
            </TextLink>
          )}
        </p>
      </header>

      <ol aria-live="polite" className="m-0 mt-10 flex flex-1 list-none flex-col gap-6 p-0">
        {messages.map(m => m.from === 'system' ? (
          <li key={m.id} className="ark-t-mono-11uc py-1 text-center text-[var(--ark-text-subtle)]">{m.text}</li>
        ) : (
          <li key={m.id} className={`flex flex-col gap-1 ${m.from === 'guest' ? 'items-end text-right' : 'items-start'}`}>
            <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{label(m)}</span>
            {m.photo && <img src={m.photo.url} alt={t('station.photo')} className="max-h-48 max-w-[70%] rounded-sm object-cover" />}
            {m.text && <p className={`ark-t-display-16 max-w-[85%] ${m.final ? '' : 'text-[var(--ark-text-subtle)]'}`}>{m.text}</p>}
          </li>
        ))}
      </ol>
      <div ref={endRef} />

      <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] mt-8 bg-[var(--ark-background)] pt-3 pb-3 sm:bottom-0 sm:pb-6">
        {voiceMode && (
          <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
            <button
              ref={holdRef} type="button" aria-pressed={talking}
              className="ark-btn ark-btn-primary ark-btn-pill ark-focusable touch-none select-none"
              onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); talk(true); }}
              onPointerUp={() => talk(false)} onPointerCancel={() => talk(false)} onBlur={() => talk(false)}
              onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) talk(true); } }}
              onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); talk(false); } }}
              onContextMenu={e => e.preventDefault()}
            >
              {talking && <StatusDot tone="amber" halo className="mr-2" />}
              {talking ? t('station.listening') : t('station.hold')}
            </button>
            <TextLink muted onClick={() => { talk(false); setVoiceMode(false); }}>{t('station.typeInstead')}</TextLink>
          </div>
        )}
        <ChatLine placeholder={t('station.placeholder')} onSubmit={send} onPhoto={() => fileRef.current?.click()} onMic={() => setVoiceMode(v => !v)} />
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => { void onPhoto(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </div>
  );
}
