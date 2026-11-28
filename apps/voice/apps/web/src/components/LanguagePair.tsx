import { Languages } from 'lucide-react';
import type { SessionSnapshot } from '@arbio-station/voice-contracts';

function modeLabel(mode: SessionSnapshot['mode']): string {
  if (mode === 'ai') return 'Arbio Station conversation';
  if (mode === 'direct') return 'Human direct';
  return 'Human translated';
}

export function LanguagePair({ snapshot }: { snapshot: SessionSnapshot }) {
  return (
    <div className="language-pair" aria-label="Session language pair and mode">
      <Languages aria-hidden="true" size={17} />
      <span>{snapshot.language.toUpperCase()} guest</span>
      <span aria-hidden="true">↔</span>
      <span>{snapshot.humanLanguage.toUpperCase()} human</span>
      <strong>{modeLabel(snapshot.mode)}</strong>
    </div>
  );
}
