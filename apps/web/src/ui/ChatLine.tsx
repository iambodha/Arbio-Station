import { useId, useState } from 'react';
import { ArrowUp, Camera, Mic } from 'lucide-react';
import { t as tNow, useT } from '../i18n/i18n';

export type ChatAuthorRole = 'guest' | 'station' | 'ai' | 'human' | 'team' | 'system';

/** Maps chat author roles (including `'ai'`) to their localized display label. */
export function chatAuthorLabel(from: ChatAuthorRole, translate: typeof tNow = tNow): string {
  switch (from) {
    case 'guest':
      return translate('station.author.guest');
    case 'ai':
      return translate('station.author.ai');
    case 'station':
      return translate('station.author.station');
    case 'human':
    case 'team':
      return translate('station.author.team');
    case 'system':
      return '';
  }
}

type Props = {
  placeholder: string;
  onSubmit(text: string): void;
  onPhoto?(): void;
  onMic?(): void;
  micActive?: boolean;
  micPaused?: boolean;
  micConnecting?: boolean;
  suggestions?: { label: string; onClick(): void }[];
  /** Shown but cannot send (e.g. nothing to send to). */
  disabled?: boolean;
};

const ICON = 'ark-focusable grid size-9 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)] disabled:opacity-40';

/** The chat input: an underlined line, never a box. Suggestions are dotted-underline text. */
export function ChatLine({ placeholder, onSubmit, onPhoto, onMic, micActive, micPaused, micConnecting, suggestions, disabled }: Props) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState('');
  const submit = () => { const v = text.trim(); if (!v || disabled) return; onSubmit(v); setText(''); };
  const micLabel = t(
    micConnecting ? 'station.connecting' : micActive ? 'station.listening' : micPaused ? 'station.voice.paused' : 'station.hold',
  );

  return (
    <div>
      <form onSubmit={e => { e.preventDefault(); submit(); }} className="flex items-center gap-1 border-b-[1.5px] border-[var(--ark-text-default)] py-2 focus-within:shadow-[0_2px_0_0_var(--ark-text-default)]">
        <label htmlFor={id} className="sr-only">{placeholder}</label>
        <input
          id={id} value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} autoComplete="off" maxLength={8000}
          className="ark-t-display-16 min-w-0 flex-1 bg-transparent py-1.5 outline-none placeholder:text-[var(--ark-text-subtle)]"
        />
        {onPhoto && <button type="button" onClick={onPhoto} aria-label={t('shell.chat.photo')} className={ICON}><Camera size={19} strokeWidth={1.5} aria-hidden /></button>}
        {onMic && <button type="button" onClick={onMic} disabled={disabled || micConnecting} aria-pressed={!!micActive} aria-label={micLabel} className={ICON}><Mic size={19} strokeWidth={1.5} aria-hidden /></button>}
        <button
          type="submit" aria-label={t('shell.chat.send')} disabled={disabled}
          className="ark-focusable ml-1 grid size-9 shrink-0 place-items-center rounded-full bg-[var(--ark-background-inverse)] text-lime disabled:opacity-40 [html[data-theme=dark]_&]:text-[var(--ark-dark-100)]"
        >
          <ArrowUp size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </form>
      {suggestions && suggestions.length > 0 && (
        <div className="ark-t-display-14 mt-4 flex flex-wrap gap-x-6 gap-y-2 text-[var(--ark-text-subtle)] sm:justify-center">
          {suggestions.map((s, i) => (
            <button key={`${i}-${s.label}`} type="button" onClick={s.onClick} className="ark-focusable rounded-sm underline decoration-dotted underline-offset-4 hover:text-[var(--ark-text-default)]">{s.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
