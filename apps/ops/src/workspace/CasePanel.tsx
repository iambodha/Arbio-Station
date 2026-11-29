import { useState } from 'react';
import { Link } from 'react-router';
import type { ActionView, DecisionRequest, TicketDetail } from '@arbio-station/api-client';
import { staff } from '../api';
import { type CardResult, resultsByCard } from '../decisions/decide';
import { DecisionCardView } from '../decisions/DecisionCardView';
import { useDirectory } from '../data/directory';
import { dateTime, label, teamLabel } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { btn, btnPrimary, h2, NextActorChip, PriorityChip, section, Spinner, StatusChip, textarea } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { Timeline } from './Timeline';
import type { TicketDetailState } from './useTicketDetail';

export const MAX_NOTE = 4000;

function Summary({ detail }: { detail: TicketDetail }) {
  const t = useT();
  const loc = useLocale();
  const dir = useDirectory();
  const r = detail.row;
  return (
    <section className={section} aria-labelledby="summary-title">
      <h2 id="summary-title" className={h2}>{t('case.summary')}</h2>
      <p className="m-0 whitespace-pre-wrap text-[15px] leading-[1.5]">{detail.summary || t('case.noSummary')}</p>
      <dl className="m-0 mt-3 grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-[var(--ark-text-subtle)]">{t('case.next')}</dt>
        <dd className="m-0">
          <NextActorChip actor={r.nextActor} names={dir.names} />
          {r.nextActor?.reason && <span className="block text-[var(--ark-text-subtle)]">{r.nextActor.reason}</span>}
          {r.nextActor?.dueAt && <span className="block text-[var(--ark-text-subtle)]">{t('case.by', { when: dateTime(r.nextActor.dueAt, loc) })}</span>}
        </dd>
        <dt className="text-[var(--ark-text-subtle)]">{t('case.priority')}</dt>
        <dd className="m-0">
          <PriorityChip p={r.priority} />
          {r.priorityReasons.length > 0 ? (
            <ul className="m-0 mt-1 list-disc pl-5" aria-label={t('case.priorityBecause')}>
              {r.priorityReasons.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <span className="ml-2 text-[var(--ark-text-subtle)]">{t('case.noReasons')}</span>
          )}
        </dd>
        <dt className="text-[var(--ark-text-subtle)]">{t('case.owner')}</dt>
        <dd className="m-0">
          {teamLabel(t, r.owningTeam)} · {r.assignee ? r.assignee.name : <span className="text-[var(--ark-text-subtle)]">{t('sheet.unassigned')}</span>}
        </dd>
        <dt className="text-[var(--ark-text-subtle)]">{t('case.category')}</dt>
        <dd className="m-0">{label(t, 'category', r.category)} · {label(t, 'kind', r.kind)}</dd>
        <dt className="text-[var(--ark-text-subtle)]">{t('case.source')}</dt>
        <dd className="m-0">{label(t, 'channel', r.channel)} · {t('case.created', { when: dateTime(r.createdAt, loc) })}</dd>
        {detail.parentId && (
          <>
            <dt className="text-[var(--ark-text-subtle)]">{t('case.parent')}</dt>
            <dd className="m-0"><Link className="ark-focusable font-mono underline underline-offset-4" to={`/tickets/${encodeURIComponent(detail.parentId)}`}>{detail.parentId}</Link></dd>
          </>
        )}
      </dl>
    </section>
  );
}

function Decisions({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  if (detail.decisions.length === 0 && results.size === 0) return null;
  const decide = async (d: DecisionRequest) => {
    try {
      const m = resultsByCard((await staff().decide(d)).results);
      setResults((p) => new Map([...p, ...m]));
    } catch (e) {
      setResults((p) => new Map([...p, [d.cardId, { ok: false, message: errorMessage(t, e) }]]));
    }
    void state.reload();
  };
  return (
    <section className={section} aria-labelledby="decisions-title">
      <h2 id="decisions-title" className={h2}>{t('case.decisions', { n: detail.decisions.length })}</h2>
      <div className="flex flex-col gap-3">
        {detail.decisions.map((c) => (
          <DecisionCardView key={c.id} card={c} result={results.get(c.id)} onDecide={decide} showTicketLink={false} />
        ))}
      </div>
    </section>
  );
}

function Children({ detail }: { detail: TicketDetail }) {
  const t = useT();
  const loc = useLocale();
  const dir = useDirectory();
  if (detail.children.length === 0) return null;
  return (
    <section className={section} aria-labelledby="children-title">
      <h2 id="children-title" className={h2}>{t('case.children', { n: detail.children.length })}</h2>
      <ul className="m-0 flex list-none flex-col p-0">
        {detail.children.map((c) => (
          <li key={c.ticketId} className="flex flex-col gap-0.5 border-b border-[var(--ark-divider)] py-2 text-[13px] last:border-b-0">
            <div className="flex flex-wrap items-center gap-2">
              <PriorityChip p={c.priority} />
              <StatusChip s={c.status} />
              <span className="font-medium">{c.title}</span>
              <span className="font-mono text-[11px] text-[var(--ark-text-subtle)]">{c.ticketId}</span>
            </div>
            <div className="flex flex-wrap gap-x-3 text-[var(--ark-text-subtle)]">
              <span>{teamLabel(t, c.owningTeam)} · {c.assignee?.name ?? t('sheet.unassigned')}</span>
              <span>{t('case.due', { when: dateTime(c.dueAt, loc) })}</span>
              <span className="inline-flex items-center gap-1">{t('case.next')}: <NextActorChip actor={c.nextActor} names={dir.names} /></span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Actions({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const loc = useLocale();
  if (detail.actions.length === 0) return null;
  const when = (a: ActionView) => a.executedAt ?? a.decidedAt ?? a.proposedAt;
  return (
    <section className={section} aria-labelledby="actions-title">
      <h2 id="actions-title" className={h2}>{t('case.actions', { n: detail.actions.length })}</h2>
      <ul className="m-0 flex list-none flex-col p-0">
        {detail.actions.map((a) => {
          const key = `action:${a.actionId}`;
          return (
            <li key={a.actionId} className="flex flex-wrap items-center gap-2 border-b border-[var(--ark-divider)] py-2 text-[13px] last:border-b-0">
              <span className="font-mono text-[10px] uppercase text-[var(--ark-text-subtle)]">{label(t, 'actionState', a.state)}</span>
              <span className="font-medium">{a.label}</span>
              {a.amountEur !== null && <span className="text-[var(--ark-text-subtle)]">{new Intl.NumberFormat(loc === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(a.amountEur)}</span>}
              <span className="font-mono text-[10px] uppercase text-[var(--ark-text-subtle)]">{label(t, 'tier', a.tier)}</span>
              <time className="text-[var(--ark-text-subtle)]" dateTime={when(a)}>{dateTime(when(a), loc)}</time>
              <span className="flex-1" />
              {a.executable && (
                <button type="button" className={btnPrimary} disabled={state.pending.has(key)} onClick={() => void state.run(key, () => staff().executeAction(detail.row.ticketId, a.actionId))}>
                  {state.pending.has(key) && <Spinner />}
                  {t('case.execute')}
                </button>
              )}
              {state.errors[key] ? <p role="alert" className="m-0 basis-full text-[var(--ark-red)]">{errorMessage(t, state.errors[key])}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function NoteComposer({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const [text, setText] = useState('');
  const busy = state.pending.has('note');
  const trimmed = text.trim();
  return (
    <section className={section} aria-labelledby="note-title">
      <h2 id="note-title" className={h2}>{t('case.noteTitle')}</h2>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!trimmed || busy) return;
          void state.run('note', () => staff().addNote(detail.row.ticketId, { text: trimmed })).then((ok) => ok && setText(''));
        }}
      >
        <textarea
          id="note-composer"
          className={textarea}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_NOTE}
          aria-label={t('case.noteLabel')}
          placeholder={t('case.notePlaceholder')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="flex items-center gap-2 text-[12px] text-[var(--ark-text-subtle)]">
          <button type="submit" className={btn} disabled={!trimmed || busy}>
            {busy && <Spinner />}
            {t('case.addNote')}
          </button>
          <span>{t('case.noteHint')}</span>
          <span className="ml-auto font-mono">{text.length}/{MAX_NOTE}</span>
        </div>
        {state.errors.note ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, state.errors.note)}</p> : null}
      </form>
    </section>
  );
}

/** Middle panel: summary, priority reasons, next actor, decisions, children, actions, notes, timeline. */
export function CasePanel({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  return (
    <div aria-label={t('case.label')} className="pb-10">
      <Summary detail={detail} />
      <Decisions detail={detail} state={state} />
      <Children detail={detail} />
      <Actions detail={detail} state={state} />
      {detail.allowedCommands.includes('note') && <NoteComposer detail={detail} state={state} />}
      <Timeline entries={detail.timeline} />
    </div>
  );
}
