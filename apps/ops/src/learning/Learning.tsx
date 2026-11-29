import { useEffect, useState } from 'react';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { errorStatus } from '../api';
import { type AutonomySuggestion, type ConfigChange, type LearningView, type RuleSuggestion, agentApi } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { Stat } from '../agent/StationPill';
import { cardBtn, cardBtnPrimary } from '../decisions/DecisionCardView';
import { useDirectory } from '../data/directory';
import { useResource } from '../data/useResource';
import { dateOnly, label, teamLabel } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useNotices } from '../live/StreamProvider';
import { useSession } from '../session/session';
import { Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';

const actionText = (t: T, a: string | null): string => (a ? label(t, 'action', a) : t('learning.thisKind'));

/** A config change in one plain sentence. */
export function changeText(t: T, c: ConfigChange): string {
  switch (c.kind) {
    case 'action_tier':
      return t(c.tier === 'safe_auto' ? 'learning.change.auto' : 'learning.change.tier', { action: actionText(t, c.actionType), tier: label(t, 'tier', c.tier) });
    case 'default_owner':
      return t('learning.change.owner', { category: label(t, 'category', c.category), team: teamLabel(t, c.team) });
    case 'priority_floor':
      return t('learning.change.floor', { category: label(t, 'category', c.category), priority: label(t, 'priority', c.minimum) });
    case 'compensation_share':
      return t('learning.change.share', { severity: c.severity, pct: Math.round(c.share * 100) });
  }
}

const ruleText = (t: T, s: RuleSuggestion): string =>
  s.plain?.trim() || t('learning.rulePlain', { n: s.occurrences, change: changeText(t, s.proposedChange) });

const autonomyText = (t: T, s: AutonomySuggestion): string =>
  s.plain?.trim() || t('learning.autoPlain', { action: actionText(t, s.actionType), pct: Math.round(s.acceptanceRate * 100), n: s.decisions });

const QUICK: MessageKey[] = ['learning.reasonExceptions', 'learning.reasonTooEarly', 'learning.reasonWrong'];

/** One suggestion: the sentence, a yes, and a "not now" that asks for a quick reason. */
function Ask({ text, yes, no, onYes, onNo }: { text: string; yes: string; no: string; onYes(): Promise<unknown>; onNo(reason: string): Promise<unknown> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const go = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    fn()
      .catch((e: unknown) => setError(e))
      .finally(() => setBusy(false));
  };
  return (
    <li className="rounded-[18px] bg-[var(--ark-background-tint)] px-5 py-4">
      <div className="flex items-start gap-3">
        <StationMark size={18} />
        <p className="m-0 flex-1 text-[16px] leading-[1.5]">{text}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 pl-[30px]">
        <button type="button" className={cardBtnPrimary} disabled={busy} onClick={() => go(onYes)}>
          {busy && !asking && <Spinner />}
          {yes}
        </button>
        <button type="button" className={cardBtn} disabled={busy} aria-expanded={asking} onClick={() => setAsking((a) => !a)}>{no}</button>
      </div>
      {asking && (
        <form
          className="mt-3 ml-[30px] flex flex-col gap-2 rounded-[14px] bg-[var(--ark-background)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) go(() => onNo(reason.trim()));
          }}
        >
          <span className="text-[13px]">{t('learning.whyNot')}</span>
          <div className="flex flex-wrap gap-1.5">
            {QUICK.map((k) => (
              <button key={k} type="button" disabled={busy} className="ark-focusable rounded-full px-2.5 py-1 text-[13px] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)]" onClick={() => go(() => onNo(t(k)))}>
                {t(k)}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              aria-label={t('learning.whyNot')}
              placeholder={t('card.rejectPlaceholder')}
              className="ark-focusable h-9 min-w-0 flex-1 rounded-full bg-[var(--ark-background-tint)] px-3.5 text-[14px] outline-none"
            />
            <button type="submit" className={cardBtn} disabled={busy || !reason.trim()}>{t('card.sendReject')}</button>
          </div>
        </form>
      )}
      {error ? <p role="alert" className="m-0 mt-2 pl-[30px] text-[13px] text-[var(--ark-red)]">{errorMessage(t, error)}</p> : null}
    </li>
  );
}

/** A small stats row: suggestions, confirmed, rules learned, waiting for you. */
function Stats({ data, pending }: { data: LearningView; pending: number }) {
  const t = useT();
  const week = useResource(() => agentApi.summary(), []);
  const s = week.data;
  const tiles: { value: string; label: string }[] = [];
  if (s && s.proposals7d > 0) {
    tiles.push({ value: String(s.proposals7d), label: t('learning.statSuggested') });
    if (s.confirmedRate7d !== null) tiles.push({ value: `${Math.round(s.confirmedRate7d * 100)}%`, label: t('learning.statConfirmed') });
  } else {
    const proposals = data.stats.reduce((n, x) => n + x.proposals, 0);
    const confirmed = data.stats.reduce((n, x) => n + x.acceptedUnchanged, 0);
    if (proposals > 0) {
      tiles.push({ value: String(proposals), label: t('learning.statSuggestedAll') });
      tiles.push({ value: `${Math.round((confirmed / proposals) * 100)}%`, label: t('learning.statConfirmedAll') });
    }
  }
  tiles.push({ value: String(s?.learnedRules ?? data.policyVersions.length), label: t('learning.statLearned') });
  tiles.push({ value: String(pending), label: t('learning.statWaiting') });
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {tiles.map((x) => (
        <Stat key={x.label} value={x.value} label={x.label} />
      ))}
    </div>
  );
}

/** Learning (leads): Station's patterns, waiting for a person to make them the default. */
export default function Learning() {
  const t = useT();
  const loc = useLocale();
  const me = useSession();
  const dir = useDirectory();
  const res = useResource(() => agentApi.learning(), []);
  useNotices(
    (ns) => {
      if (ns.some((n) => n.resource === 'policy')) void res.reload();
    },
    () => void res.reload(),
    1000,
  );
  useEffect(() => {
    document.title = `${t('nav.learning')} · ${t('app.title')}`;
  }, [t]);

  const done = async (p: Promise<unknown>) => {
    await p;
    await res.reload();
  };

  let body;
  if (!me.lead || errorStatus(res.error) === 403) body = <EmptyState title={t('learning.leadsOnly')} />;
  else if (res.error && !res.data) body = <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} />;
  else if (!res.data) body = <Loading />;
  else {
    const d = res.data;
    const rules = d.suggestions.filter((s) => s.status === 'pending');
    const autos = d.autonomySuggestions.filter((s) => s.status === 'pending');
    const versions = d.policyVersions.slice().reverse();
    const empty = rules.length === 0 && autos.length === 0 && versions.length === 0;
    body = (
      <>
        <Stats data={d} pending={rules.length + autos.length} />
        {empty && (
          <div className="flex flex-col items-center gap-3 py-8">
            <StationMark size={36} />
            <EmptyState title={t('learning.emptyTitle')} body={t('learning.emptyBody')} />
          </div>
        )}
        {rules.length > 0 && (
          <section aria-labelledby="noticed-title" className="flex flex-col gap-3">
            <h2 id="noticed-title" className="m-0 text-[13px] font-medium text-[var(--ark-text-subtle)]">{t('learning.noticed')}</h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {rules.map((s) => (
                <Ask
                  key={s.id}
                  text={ruleText(t, s)}
                  yes={t('learning.makeDefault')}
                  no={t('learning.notNow')}
                  onYes={() => done(agentApi.approveRule(s.id))}
                  onNo={(reason) => done(agentApi.rejectRule(s.id, reason))}
                />
              ))}
            </ul>
          </section>
        )}
        {autos.length > 0 && (
          <section aria-labelledby="alone-title" className="flex flex-col gap-3">
            <h2 id="alone-title" className="m-0 text-[13px] font-medium text-[var(--ark-text-subtle)]">{t('learning.readyAlone')}</h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {autos.map((s) => (
                <Ask
                  key={s.id}
                  text={autonomyText(t, s)}
                  yes={t('learning.letStation')}
                  no={t('learning.keepAsking')}
                  onYes={() => done(agentApi.promote(s.actionType, t('learning.promoteReason', { pct: Math.round(s.acceptanceRate * 100), n: s.decisions })))}
                  onNo={(reason) => done(agentApi.dismissAutonomy(s.id, reason))}
                />
              ))}
            </ul>
          </section>
        )}
        {versions.length > 0 && (
          <section aria-labelledby="learned-title" className="flex flex-col gap-3">
            <h2 id="learned-title" className="m-0 text-[13px] font-medium text-[var(--ark-text-subtle)]">{t('learning.learned')}</h2>
            <ul className="m-0 flex list-none flex-col p-0">
              {versions.map((v) => (
                <li key={v.version} className="flex flex-col gap-0.5 border-b border-[var(--ark-divider)] py-3 text-[14px] last:border-b-0">
                  {v.changes.map((c, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: changes of one version have no id.
                    <span key={i}>{changeText(t, c)}</span>
                  ))}
                  <span className="text-[12px] text-[var(--ark-text-subtle)]">
                    {t('learning.approvedBy', { who: dir.names.get(v.approvedBy) ?? t('who.lead'), when: dateOnly(v.createdAt, loc) })}
                    {v.reason && ` · ${v.reason}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby="learning-title" className="mx-auto flex w-full max-w-[760px] flex-col gap-8 px-4 py-8 sm:px-6">
      <header>
        <h1 id="learning-title" className="ark-t-display-24 m-0">{t('learning.title')}</h1>
        <p className="m-0 mt-1 text-[14px] text-[var(--ark-text-subtle)]">{t('learning.intro')}</p>
      </header>
      {body}
    </section>
  );
}
