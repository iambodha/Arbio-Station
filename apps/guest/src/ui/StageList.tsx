import { useContext } from 'react';
import type { ReactNode } from 'react';
import type { GuestCaseView, GuestQuestion } from '../clients/types';
import { STAGE_ORDER } from '../domain/stage';
import type { GuestStage } from '../domain/stage';
import { formatDate, useT } from '../i18n/i18n';
import { StayContext } from '../StayContext';
import { AnswerBlock } from './AnswerBlock';
import { StatusDot } from '@arbio-station/ui';

type Step = Exclude<GuestStage, 'waiting_on_you'>;
type Props = {
  stage: GuestStage;
  updates: GuestCaseView['updates'];
  question?: GuestQuestion | null;
  onAnswer?(optionId: string): void;
  /** Where "Waiting on you" is inserted when stage is waiting_on_you. Default 'understood'. */
  waitingAfter?: Step;
  /** Passed into the lime AnswerBlock as its children. */
  answerSlot?: ReactNode;
};
type Item = { stage: GuestStage; state: 'done' | 'current' | 'todo'; updates: Props['updates'] };

function build(stage: GuestStage, updates: Props['updates'], waitingAfter: Step): Item[] {
  const items: Item[] = [];
  if (stage === 'waiting_on_you') {
    const cut = STAGE_ORDER.indexOf(waitingAfter) + 1;
    STAGE_ORDER.forEach((s, i) => {
      if (i === cut) items.push({ stage, state: 'current', updates: [] });
      items.push({ stage: s, state: i < cut ? 'done' : 'todo', updates: [] });
    });
  } else {
    const cur = STAGE_ORDER.indexOf(stage);
    STAGE_ORDER.forEach((s, i) => items.push({
      stage: s, updates: [],
      state: i < cur || stage === 'resolved' ? 'done' : i === cur ? 'current' : 'todo',
    }));
  }
  // Updates are one list with the stages: first under "Reported", latest under the current step, the rest under the last done step.
  const current = items.findIndex(i => i.state === 'current');
  const lastDone = items.findLastIndex(i => i.state === 'done');
  const sorted = [...updates].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  sorted.forEach((u, n) => {
    const target = n === 0 ? 0 : n === sorted.length - 1 && current > 0 ? current : Math.max(lastDone, 0);
    items[target]!.updates.push(u);
  });
  return items;
}

const DOT = { done: 'ink', current: 'amber', todo: 'ring' } as const;

/** Approved design "V": stages and guest-visible updates in one vertical list; the lime answer sits under the current step. */
export function StageList({ stage, updates, question, onAnswer, waitingAfter = 'understood', answerSlot }: Props) {
  const t = useT();
  const tz = useContext(StayContext)?.stay.timeZone ?? 'Europe/Berlin';
  const items = build(stage, updates, waitingAfter);

  return (
    <ol aria-label={t('shell.stage.label')} className="relative m-0 list-none p-0 pl-[26px]">
      <span aria-hidden className="absolute top-2 bottom-2 left-[5px] w-[1.5px] bg-[var(--ark-divider)]" />
      {items.map(it => (
        <li key={it.stage} aria-current={it.state === 'current' ? 'step' : undefined} className="relative pb-4 last:pb-0">
          <StatusDot tone={DOT[it.state]} halo={it.state === 'current'} size={11} className="absolute top-[6px] -left-[26px]" />
          <p className={`ark-t-display-16 ${it.state === 'todo' ? 'text-[var(--ark-text-subtle)] opacity-70' : ''} ${it.state === 'current' ? 'font-medium' : ''}`}>
            {t(`shell.stage.${it.stage}`)}
          </p>
          {it.updates.map(u => (
            <p key={u.at + u.text} className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
              <time dateTime={u.at} className="mr-2">{formatDate(u.at, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, tz)}</time>
              {u.text}
            </p>
          ))}
          {it.state === 'current' && question && onAnswer && (
            <div className="mt-3"><AnswerBlock variant="block" question={question} onAnswer={onAnswer}>{answerSlot}</AnswerBlock></div>
          )}
        </li>
      ))}
    </ol>
  );
}
