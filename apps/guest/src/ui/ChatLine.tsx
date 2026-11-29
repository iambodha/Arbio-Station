import { useId, useState } from 'react';
import { ArrowUp, Camera, Mic } from 'lucide-react';
import { useT } from '../i18n/i18n';

type Props = {
  placeholder: string;
  onSubmit(text: string): void;
  onPhoto?(): void;
  onMic?(): void;
  suggestions?: { label: string; onClick(): void }[];
  /** No session yet (or none possible): the line is shown but cannot send. */
  disabled?: boolean;
  /** The mic is recording: the mic icon turns red and pulses; tapping it again stops. */
  listening?: boolean;
  /** Placeholder while listening. */
  listeningLabel?: string;
};

const ICON = 'ark-focusable grid size-9 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]';

/** The chat input: an underlined line, never a box. Suggestions are dotted-underline text. */
export function ChatLine({ placeholder, onSubmit, onPhoto, onMic, suggestions, disabled, listening = false, listeningLabel }: Props) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState('');
  const submit = () => { const v = text.trim(); if (!v || disabled) return; onSubmit(v); setText(''); };

  return (
    <div>
      <form onSubmit={e => { e.preventDefault(); submit(); }} className="flex items-center gap-1 border-b-[1.5px] border-[var(--ark-text-default)] py-2 focus-within:shadow-[0_2px_0_0_var(--ark-text-default)]">
        <label htmlFor={id} className="sr-only">{placeholder}</label>
        <input
          id={id} value={text} onChange={e => setText(e.target.value)} placeholder={listening && listeningLabel ? listeningLabel : placeholder} autoComplete="off" maxLength={8000}
          className="ark-t-display-16 min-w-0 flex-1 bg-transparent py-1.5 outline-none placeholder:text-[var(--ark-text-subtle)]"
        />
        {onPhoto && <button type="button" onClick={onPhoto} aria-label={t('shell.chat.photo')} className={ICON}><Camera size={19} strokeWidth={1.5} aria-hidden /></button>}
        {onMic && (
          <button
            type="button" onClick={onMic} disabled={disabled} aria-pressed={listening}
            aria-label={listening ? t('shell.chat.micStop') : t('shell.chat.mic')}
            className={listening
              ? 'ark-focusable grid size-9 place-items-center rounded-full bg-red text-white animate-pulse motion-reduce:animate-none'
              : `${ICON} disabled:opacity-40`}
          >
            <Mic size={19} strokeWidth={1.5} aria-hidden />
          </button>
        )}
        <button
          type="submit" aria-label={t('shell.chat.send')} disabled={disabled}
          className="ark-focusable ml-1 grid size-9 shrink-0 place-items-center rounded-full bg-[var(--ark-background-inverse)] text-lime disabled:opacity-40 [html[data-theme=dark]_&]:text-[var(--ark-dark-100)]"
        >
          <ArrowUp size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </form>
      {suggestions && suggestions.length > 0 && (
        <div className="ark-t-display-14 mt-4 flex flex-wrap justify-center gap-x-6 gap-y-2 text-[var(--ark-text-subtle)]">
          {suggestions.map((s, i) => (
            <button key={`${i}-${s.label}`} type="button" onClick={s.onClick} className="ark-focusable rounded-sm underline decoration-dotted underline-offset-4 hover:text-[var(--ark-text-default)]">{s.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
