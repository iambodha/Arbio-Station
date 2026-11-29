import { useState } from 'react';
import type { Conversation, TranscriptTurn } from '@arbio-station/api-client';
import { ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { useResource } from '../data/useResource';
import { dateTime, label, timeOnly } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { useNotices } from '../live/StreamProvider';
import { AuthAudio } from '../ui/AuthMedia';
import { errorMessage } from '../ui/errors';

function Turn({ turn }: { turn: TranscriptTurn }) {
  const t = useT();
  const loc = useLocale();
  const [orig, setOrig] = useState(false);
  const who = turn.speaker === 'staff' ? turn.speakerName ?? t('speaker.staff') : t(turn.speaker === 'guest' ? 'speaker.guest' : 'speaker.station');
  const tone = turn.speaker === 'guest' ? 'bg-[var(--ark-background-tint)]' : turn.speaker === 'staff' ? 'bg-[color-mix(in_srgb,var(--ark-brand)_35%,transparent)]' : 'border border-[var(--ark-divider)]';
  return (
    <li className="flex flex-col gap-0.5">
      <div className="flex items-baseline gap-2 text-[11px] text-[var(--ark-text-subtle)]">
        <span className="font-medium text-[var(--ark-text-default)]">{who}</span>
        <time dateTime={turn.at} className="font-mono">{timeOnly(turn.at, loc)}</time>
        {turn.language && <span className="font-mono uppercase">{turn.language}</span>}
      </div>
      <p className={`m-0 whitespace-pre-wrap rounded-[10px] px-2.5 py-1.5 text-[13px] leading-[1.45] ${tone}`} lang={orig ? turn.language ?? undefined : undefined}>
        {orig && turn.originalText ? turn.originalText : turn.text}
      </p>
      {turn.originalText && (
        <button type="button" aria-pressed={orig} onClick={() => setOrig((o) => !o)} className="ark-focusable self-start text-xs text-[var(--ark-text-subtle)] underline">
          {orig ? t('transcript.showTranslation') : t('transcript.showOriginal', { lang: turn.language ?? '' })}
        </button>
      )}
    </li>
  );
}

export function TurnList({ turns }: { turns: readonly TranscriptTurn[] }) {
  const t = useT();
  if (turns.length === 0) return <p className="text-[13px] text-[var(--ark-text-subtle)]">{t('transcript.empty')}</p>;
  return (
    <ol className="m-0 flex list-none flex-col gap-2.5 p-0" aria-label={t('transcript.turns')}>
      {turns.map((turn) => (
        <Turn key={turn.id} turn={turn} />
      ))}
    </ol>
  );
}

export function ConversationMeta({ c }: { c: Conversation | Pick<Conversation, 'channel' | 'status' | 'startedAt' | 'endedAt' | 'guestName' | 'language'> }) {
  const t = useT();
  const loc = useLocale();
  return (
    <p className="m-0 flex flex-wrap gap-x-3 text-xs text-[var(--ark-text-subtle)]">
      <span>{label(t, 'channel', c.channel)}</span>
      <span>{c.status === 'active' ? t('live.active') : t('live.ended')}</span>
      <span>{t('transcript.started', { when: dateTime(c.startedAt, loc) })}</span>
      {c.endedAt && <span>{t('transcript.endedAt', { when: dateTime(c.endedAt, loc) })}</span>}
      {c.guestName && <span>{c.guestName}</span>}
      {c.language && <span className="font-mono uppercase">{c.language}</span>}
    </p>
  );
}

/** A stored conversation (`GET /conversations/:id`): summary, recording, every turn. Live while active. */
export function TranscriptView({ conversationId }: { conversationId: string }) {
  const t = useT();
  const res = useResource(() => staff().conversation(conversationId), [conversationId]);
  useNotices(
    (ns) => {
      if (ns.some((n) => n.conversationId === conversationId)) void res.reload();
    },
    () => void res.reload(),
  );
  if (res.error && !res.data) return <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} />;
  if (!res.data) return <Loading label={t('transcript.loading')} />;
  const c = res.data;
  return (
    <div className="flex flex-col gap-3">
      <ConversationMeta c={c} />
      {c.summary && (
        <p className="m-0 rounded-[10px] border border-[var(--ark-divider)] px-3 py-2 text-[13px]">
          <span className="font-mono text-[10px] uppercase text-[var(--ark-text-subtle)]">{t('transcript.summary')} · </span>
          {c.summary}
        </p>
      )}
      {c.recordingUrl && <AuthAudio path={c.recordingUrl} label={t('transcript.recording')} />}
      <TurnList turns={c.turns} />
    </div>
  );
}
