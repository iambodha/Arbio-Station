import { useState } from 'react';
import type { ConversationMode } from '@arbio-station/voice-contracts';

const modes: { value: ConversationMode; label: string; description: string }[] = [
  { value: 'ai', label: 'Arbio Station AI', description: 'Arbio Station speaks with the guest' },
  { value: 'direct', label: 'Human direct', description: 'Original voices connect directly' },
  { value: 'translated', label: 'Human translated', description: 'Translated target audio by default' }
];

export function ModeControl({
  mode,
  disabled,
  translatedAvailable,
  onChange
}: {
  mode: ConversationMode;
  disabled: boolean;
  translatedAvailable: boolean;
  onChange: (mode: ConversationMode) => Promise<boolean>;
}) {
  const [busyMode, setBusyMode] = useState<ConversationMode | null>(null);

  const select = async (nextMode: ConversationMode): Promise<void> => {
    if (nextMode === mode || busyMode || (nextMode === 'translated' && !translatedAvailable)) return;
    setBusyMode(nextMode);
    try {
      await onChange(nextMode);
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <section className="panel" aria-labelledby="mode-control-title">
      <h2 id="mode-control-title">Manual mode control</h2>
      <p className="muted-text">Mode changes increment the audio authority epoch and invalidate stale generated output. Automatic escalation policy is not implemented.</p>
      <div className="segmented-control" role="group" aria-label="Conversation mode">
        {modes.map((option) => {
          const unavailableTranslated = option.value === 'translated' && !translatedAvailable;
          const description = unavailableTranslated
            ? 'Unavailable for same-language rooms; use Human direct'
            : option.description;
          return (
            <button
              key={option.value}
              type="button"
              className={option.value === mode ? 'segment selected' : 'segment'}
              aria-pressed={option.value === mode}
              disabled={disabled || busyMode !== null || unavailableTranslated}
              onClick={() => void select(option.value)}
              title={description}
            >
              <strong>{option.label}</strong>
              <span>{busyMode === option.value ? 'Changing…' : description}</span>
            </button>
          );
        })}
      </div>
      {!translatedAvailable ? (
        <p className="status-text warning" role="note">
          Guest and support use the same language. Human translated would produce no audio path; use Human direct.
        </p>
      ) : null}
    </section>
  );
}
