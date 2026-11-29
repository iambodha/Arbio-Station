import { StatusDot, TextLink } from '@arbio-station/ui';
import { useT } from '../../i18n/i18n';
import type { ProposalView } from './thread';
import { useStay } from '../../StayContext';

const ON_LIME = 'text-[var(--ark-dark-100)]';
const PRIMARY = 'ark-btn ark-btn-pill ark-focusable min-h-9 bg-[var(--ark-dark-100)] px-4 py-2 text-xs text-[var(--ark-light-100)] disabled:opacity-40';
const LINK =
  'ark-focusable rounded-sm underline underline-offset-4 decoration-[color-mix(in_srgb,var(--ark-dark-100)_40%,transparent)] hover:decoration-current disabled:opacity-40';

/**
 * "Shall I send this to the Arbio team?" (docs/product/CONTRACTS.md §3b). Lime while Station waits
 * for the guest's answer; afterwards a quiet line with the real ticket id once the API opened it.
 */
export function ProposalCard({ p, base, onAnswer }: { p: ProposalView; base: string; onAnswer(confirm: boolean): void }) {
  const { tickets } = useStay();
  // Older proposals carry no number: look it up in the guest's tickets ("C-1042").
  const refOf = (id: string, n: number | null | undefined): string => {
    const num = n ?? tickets.data?.tickets.find((x) => x.ticketId === id)?.number;
    return num ? `C-${num}` : id;
  };
  const t = useT();
  const head = (
    <>
      <p className="ark-t-display-16 font-medium">{p.title}</p>
      {p.summary && <p className="ark-t-display-14 opacity-80">{p.summary}</p>}
    </>
  );

  if (p.status === 'awaiting_confirmation')
    return (
      <div role="group" aria-label={t('station.proposal.label')} className={`flex flex-col gap-2 rounded-[18px] bg-lime px-5 py-4 ${ON_LIME}`}>
        {head}
        <p className="ark-t-display-16 mt-2">{t('station.proposal.ask')}</p>
        {p.answerFailed && (
          <p role="alert" className="ark-t-display-14">
            {t('station.proposal.answerFailed')}{' '}
            <TextLink to={`${base}/issues/new`} className={ON_LIME}>
              {t('station.proposal.reportInstead')}
            </TextLink>
          </p>
        )}
        <div className="ark-t-display-14 mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" className={PRIMARY} disabled={p.answering} onClick={() => onAnswer(true)}>
            {p.answering ? t('station.proposal.answering') : t('station.proposal.send')}
          </button>
          <button type="button" className={LINK} disabled={p.answering} onClick={() => onAnswer(false)}>
            {t('station.proposal.notNow')}
          </button>
        </div>
      </div>
    );

  const line = (() => {
    switch (p.status) {
      case 'sending':
        return { tone: 'amber' as const, text: t('station.proposal.sending') };
      case 'sent':
        return { tone: 'ink' as const, text: p.ticketId ? t('station.proposal.sent', { id: refOf(p.ticketId, p.ticketNumber) }) : t('station.proposal.sentNoId') };
      case 'failed':
        return { tone: p.retrying ? ('amber' as const) : ('red' as const), text: t(p.retrying ? 'station.proposal.retrying' : 'station.proposal.failed') };
      default:
        return { tone: 'ring' as const, text: t('station.proposal.declined') };
    }
  })();

  return (
    <div className="flex flex-col gap-1 border-l-[1.5px] border-[var(--ark-divider-strong)] pl-4" aria-live="polite">
      {head}
      <p className="ark-t-display-14 mt-1 flex items-center gap-2">
        <StatusDot tone={line.tone} halo={line.tone === 'amber'} />
        <span>{line.text}</span>
      </p>
      {p.status === 'sent' && p.ticketId && (
        <TextLink to={`${base}/issues/${encodeURIComponent(p.ticketId)}`} className="ark-t-display-14 self-start">
          {t('station.proposal.open')}
        </TextLink>
      )}
      {((p.status === 'failed' && !p.retrying) || p.status === 'declined') && (
        <TextLink to={`${base}/issues/new`} className="ark-t-display-14 self-start">
          {t('station.proposal.reportInstead')}
        </TextLink>
      )}
    </div>
  );
}
