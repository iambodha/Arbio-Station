import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { getLocale, setLocale, t as tNow, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { ChatLine } from '../ui/ChatLine';
import { TextLink } from '../ui/TextLink';
import type { Locale } from '../domain/types';
import { ensureConversation, newConversationRef, newTurnDraft, sendTurn } from '../guest-api/turns';
import { checkPhoto, uploadPhoto } from '../guest-api/upload';
import { parseLocaleCommand } from './station/commands';

type Msg = {
  id: string;
  from: 'guest' | 'station' | 'system';
  text: string;
  photoUrl?: string;
  state?: 'sending' | 'sent' | 'pending' | 'failed' | 'not_available';
};

const autonym = (l: Locale) => {
  const n = new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l;
  return n.charAt(0).toUpperCase() + n.slice(1);
};

/**
 * Station as a typed web_chat conversation. Voice is the voice workstream's interface and is not
 * faked here. Until the conversations module is wired, a send honestly says "not available yet".
 */
export default function Station() {
  const t = useT();
  useStay();
  const [params] = useSearchParams();
  const voice = useRef<VoiceClient | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<'connecting' | 'live' | 'demo' | 'unavailable'>('connecting');
  const [voiceMode, setVoiceMode] = useState(params.get('voice') === '1');
  const [talking, setTalking] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [uploading, setUploading] = useState(false);

  const add = (m: Msg) => setMessages((list) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m]));
  const patch = (id: string, state: Msg['state']) => setMessages((list) => list.map((x) => (x.id === id ? { ...x, state } : x)));
  const system = (text: string) => add({ id: `system-${Date.now()}-${messages.length}`, from: 'system', text });
  const switchTo = (l: Locale) => {
    setLocale(l);
    system(tNow('station.langSwitched', { lang: autonym(l) }));
  };

  const send = (text: string) => {
    const l = parseLocaleCommand(text);
    if (l) {
      switchTo(l);
      return;
    }
    const draft = newTurnDraft({ text });
    add({ id: draft.turnId, from: 'guest', text, state: 'sending' });
    void sendTurn(conversation.current, draft).then((outcome) => {
      if (outcome.kind === 'accepted') patch(draft.turnId, 'sent');
      else if (outcome.kind === 'pending') patch(draft.turnId, 'pending');
      else if (outcome.kind === 'not_available') patch(draft.turnId, 'not_available');
      else patch(draft.turnId, 'failed');
    });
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
    if (!file || uploading) return;
    const problem = checkPhoto(file);
    if (problem) {
      system(tNow(problem === 'type' ? 'station.photo.type' : 'station.photo.size'));
      return;
    }
    setUploading(true);
    try {
      const conversationId = await ensureConversation(conversation.current);
      const attachmentId = await uploadPhoto(conversationId, file);
      const url = URL.createObjectURL(file);
      const draft = newTurnDraft({ text: '', attachmentIds: [attachmentId] });
      add({ id: draft.turnId, from: 'guest', text: '', photoUrl: url, state: 'sending' });
      const outcome = await sendTurn(conversation.current, draft);
      patch(draft.turnId, outcome.kind === 'accepted' ? 'sent' : outcome.kind === 'pending' ? 'pending' : outcome.kind === 'not_available' ? 'not_available' : 'failed');
    } catch {
      system(tNow('station.photo.error'));
    } finally {
      setUploading(false);
    }
  };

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
        {messages.map((m) => m.from === 'system' ? (
          <li key={m.id} className="font-mono text-[11px] uppercase tracking-wider py-1 text-center text-[var(--ark-text-subtle)]">{m.text}</li>
        ) : (
          <li key={m.id} className={`flex flex-col gap-1 ${m.from === 'guest' ? 'items-end text-right' : 'items-start'}`}>
            <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--ark-text-subtle)]">
              {m.from === 'guest' ? t('station.author.guest') : t('station.author.station')}
              {m.state === 'sending' ? ` · ${t('station.msg.sending')}` : null}
              {m.state === 'pending' ? ` · ${t('station.msg.pending')}` : null}
              {m.state === 'not_available' ? ` · ${t('station.msg.notYet')}` : null}
              {m.state === 'failed' ? ` · ${t('station.msg.failed')}` : null}
            </span>
            {m.photoUrl && <img src={m.photoUrl} alt={t('station.photo')} className="max-h-48 max-w-[70%] rounded-sm object-cover" />}
            {m.text && <p className="ark-t-display-16 max-w-[85%]">{m.text}</p>}
          </li>
        ))}
      </ol>
      <div ref={endRef} />

      <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] mt-8 bg-[var(--ark-background)] pt-3 pb-3 sm:bottom-0 sm:pb-6">
        <ChatLine
          placeholder={t('station.placeholder')}
          onSubmit={send}
          onPhoto={() => fileRef.current?.click()}
        />
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { void onPhoto(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </div>
  );
}
