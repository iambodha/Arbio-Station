import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { TicketDetail } from '@arbio-station/api-client';
import { ErrorState, Loading } from '@arbio-station/ui';
import { errorStatus } from '../api';
import { useDirectory } from '../data/directory';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useHotkeys } from '../shell/hotkeys';
import { btn, NextActorChip, PriorityChip, SlaCell, StatusChip } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { CasePanel } from './CasePanel';
import { CommandBar } from './Commands';
import { EvidencePanel } from './EvidencePanel';
import { GuestPanel } from './GuestPanel';
import { type TicketDetailState, useTicketDetail } from './useTicketDetail';

type Tab = 'evidence' | 'case' | 'guest';

export function useBack(selected?: string) {
  const nav = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  return () => nav(`/${state?.from ?? ''}`, { state: { selected } });
}

export function BackButton({ selected }: { selected?: string }) {
  const t = useT();
  const back = useBack(selected);
  return (
    <button type="button" onClick={back} className={btn}>
      ← {t('common.back')} <kbd aria-hidden className="ml-1 rounded-[3px] border border-[var(--ark-divider-strong)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">esc</kbd>
    </button>
  );
}

function Header({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const dir = useDirectory();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const r = detail.row;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--ark-divider-medium)] px-4 py-2.5">
      <BackButton selected={r.ticketId} />
      <PriorityChip p={r.priority} />
      <h1 className="m-0 min-w-0 text-lg font-medium tracking-[-0.01em]">{r.title}</h1>
      <span className="font-mono text-[11px] text-[var(--ark-text-subtle)]">{r.ticketId}</span>
      <StatusChip s={r.status} />
      <div className="flex flex-wrap items-center gap-3.5 text-xs text-[var(--ark-text-subtle)]">
        {r.unitName && <span>{r.unitName}</span>}
        {r.guestName && <span>{t('case.guest', { name: r.guestName })}</span>}
        <span className="inline-flex items-center gap-1">{t('case.next')}: <NextActorChip actor={r.nextActor} names={dir.names} /></span>
        <span>{t('col.due')} <SlaCell dueAt={r.dueAt} now={now} /></span>
      </div>
      <span className="flex-1" />
      <div className="flex flex-wrap items-center gap-2">
        <CommandBar detail={detail} state={state} />
      </div>
    </header>
  );
}

const TABS: [Tab, MessageKey][] = [
  ['evidence', 'workspace.tabEvidence'],
  ['case', 'workspace.tabCase'],
  ['guest', 'workspace.tabGuest'],
];

export function WorkspaceView({ detail, state, tab, onTab }: { detail: TicketDetail; state: TicketDetailState; tab: Tab; onTab(t: Tab): void }) {
  const t = useT();
  // Below 1100px only the active panel shows; at >= 1100px all three sit in the grid.
  const panel = (x: Tab) => `${tab === x ? 'block' : 'hidden'} min-[1100px]:block`;
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <Header detail={detail} state={state} />
      {state.error && detail ? <p role="alert" className="m-0 border-b border-[var(--ark-divider)] px-4 py-1.5 text-[12px] text-[var(--ark-red)]">{t('workspace.refreshFailed', { reason: errorMessage(t, state.error) })}</p> : null}
      <div role="tablist" aria-label={t('workspace.panels')} className="flex border-b border-[var(--ark-divider-medium)] min-[1100px]:hidden">
        {TABS.map(([id, key]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => onTab(id)}
            className={`ark-focusable flex-1 cursor-pointer border-b-2 p-2.5 ${tab === id ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)]'}`}
          >
            {t(key)}
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 min-[1100px]:grid-cols-[300px_minmax(0,1fr)_320px]">
        <div className={`${panel('evidence')} min-h-0 overflow-auto border-r border-[var(--ark-divider-medium)]`}>
          <EvidencePanel detail={detail} state={state} />
        </div>
        <main aria-label={t('case.label')} className={`${panel('case')} min-h-0 overflow-auto border-r border-[var(--ark-divider-medium)]`}>
          <CasePanel detail={detail} state={state} />
        </main>
        <div className={`${panel('guest')} min-h-0 overflow-auto`}>
          <GuestPanel detail={detail} />
        </div>
      </div>
    </div>
  );
}

export default function CaseWorkspace() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const state = useTicketDetail(ticketId);
  const [tab, setTab] = useState<Tab>('case');
  const back = useBack(ticketId);
  useHotkeys({
    Escape: () => {
      void back();
    },
    n: () => {
      const el = document.getElementById('note-composer');
      if (!el) return false;
      setTab('case');
      requestAnimationFrame(() => el.focus());
    },
  });
  useEffect(() => {
    if (state.detail) document.title = `${state.detail.row.title} · ${t('app.title')}`;
  }, [state.detail, t]);

  if (state.error && !state.detail) {
    if (errorStatus(state.error) === 404)
      return (
        <div className="p-6">
          <h1 className="mb-3 text-lg font-medium">{t('workspace.notFound')}</h1>
          <p className="mb-4 text-[var(--ark-text-subtle)]">{t('workspace.notFoundBody')}</p>
          <BackButton />
        </div>
      );
    return <ErrorState message={errorMessage(t, state.error)} onRetry={() => void state.reload()} />;
  }
  if (!state.detail) return <Loading label={t('workspace.loading')} />;
  return <WorkspaceView detail={state.detail} state={state} tab={tab} onTab={setTab} />;
}
