import type { GuestTicketDetail } from '@arbio-station/api-client';
import { StatusDot } from '@arbio-station/ui';
import type { ReactNode } from 'react';
import { type GuestStage, STAGE_ORDER, stageOf } from '../domain/stage';
import { formatDate, useT } from '../i18n/i18n';

type Item = { stage: GuestStage; state: 'done' | 'current' | 'todo'; updates: { at: string; text: string }[] };

/** The steps, in order, with "Waiting on you" inserted after "In progress" when it applies. */
export function buildStages(stage: GuestStage, history: GuestTicketDetail['history']): Item[] {
  const steps: GuestStage[] =
    stage === 'waiting_on_you' ? ['reported', 'in_progress', 'waiting_on_you', 'scheduled', 'fixed_pending_confirmation', 'resolved'] : [...STAGE_ORDER];
  const cur = steps.indexOf(stage);
  const items: Item[] = steps.map((s, i) => ({ stage: s, updates: [], state: stage === 'resolved' || i < cur ? 'done' : i === cur ? 'current' : 'todo' }));
  for (const h of [...history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const at = steps.indexOf(stageOf({ status: h.status, timeWindow: null }));
    // An entry for a step not reached (or not shown) goes under the latest reached step.
    const target = at >= 0 && at <= Math.max(cur, 0) ? at : Math.max(cur, 0);
    items[target]?.updates.push({ at: h.at, text: h.text });
  }
  return items;
}

const DOT = { done: 'ink', current: 'amber', todo: 'ring' } as const;
const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** Approved design "V": stages and guest-visible history in one vertical list; the lime answer sits under the current step. */
export function StageList({ stage, history, timeZone, answer }: { stage: GuestStage; history: GuestTicketDetail['history']; timeZone: string; answer?: ReactNode }) {
  const t = useT();
  const items = buildStages(stage, history);
  return (
    <ol aria-label={t('shell.stage.label')} className="relative m-0 list-none p-0 pl-[26px]">
      <span aria-hidden className="absolute top-2 bottom-2 left-[5px] w-[1.5px] bg-[var(--ark-divider)]" />
      {items.map((it) => (
        <li key={it.stage} aria-current={it.state === 'current' ? 'step' : undefined} className="relative pb-4 last:pb-0">
          <StatusDot tone={DOT[it.state]} halo={it.state === 'current'} size={11} className="absolute top-[6px] -left-[26px]" />
          <p className={`ark-t-display-16 ${it.state === 'todo' ? 'text-[var(--ark-text-subtle)] opacity-70' : ''} ${it.state === 'current' ? 'font-medium' : ''}`}>
            {t(`shell.stage.${it.stage}`)}
          </p>
          {it.updates.map((u) => (
            <p key={u.at + u.text} className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
              <time dateTime={u.at} className="mr-2">
                {formatDate(u.at, WHEN, timeZone)}
              </time>
              {u.text}
            </p>
          ))}
          {it.state === 'current' && answer && <div className="mt-3">{answer}</div>}
        </li>
      ))}
    </ol>
  );
}
