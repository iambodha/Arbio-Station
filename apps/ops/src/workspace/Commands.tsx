import { useState, type FormEvent, type ReactNode } from 'react';
import type { TicketCommand, TicketDetail } from '@arbio-station/api-client';
import type { CaseStatus, TeamId } from '@arbio-station/tickets';
import { MoreHorizontal, Users } from 'lucide-react';
import { errorIssues, errorStatus, staff } from '../api';
import { useDirectory } from '../data/directory';
import { label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { initials, useSession } from '../session/session';
import { btn, btnPrimary, field, fieldLabel, Spinner, textarea } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import { Menu, menuItem } from '../ui/Menu';
import type { TicketDetailState } from './useTicketDetail';

type Open = Exclude<TicketCommand, 'claim' | 'accept' | 'note'> | null;

function ErrorBlock({ e }: { e: unknown }) {
  const t = useT();
  if (!e) return null;
  const issues = errorIssues(e);
  const blockers = errorStatus(e) === 409 && issues.length > 0;
  return (
    <div role="alert" className="rounded-md border border-[var(--ark-red)] px-3 py-2 text-[13px] text-[var(--ark-red)]">
      <p className="m-0">{blockers ? t('cmd.closeBlocked') : errorMessage(t, e)}</p>
      {issues.length > 0 && (
        <ul className="m-0 mt-1 list-disc pl-5">
          {issues.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReasonForm({ submitLabel, onSubmit, busy, error, children, required = true }: { submitLabel: string; onSubmit(reason: string): void; busy: boolean; error: unknown; children?: ReactNode; required?: boolean }) {
  const t = useT();
  const [reason, setReason] = useState('');
  const ok = !required || reason.trim().length > 0;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ok && !busy) onSubmit(reason.trim());
      }}
    >
      {children}
      <label className={fieldLabel}>
        {t('cmd.reason')}
        {/* biome-ignore lint/a11y/noAutofocus: the reason is the dialog's one question. */}
        <textarea className={textarea} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} required={required} autoFocus />
      </label>
      <ErrorBlock e={error} />
      <div className="flex gap-2">
        <button type="submit" className={btnPrimary} disabled={!ok || busy}>
          {busy && <Spinner />}
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

function HandoverForm({ detail, onSubmit, busy, error }: { detail: TicketDetail; onSubmit(b: { toTeam: TeamId; toAssignee?: string; reason: string }): void; busy: boolean; error: unknown }) {
  const t = useT();
  const dir = useDirectory();
  const me = useSession();
  const teams = dir.data?.teams ?? [];
  const [team, setTeam] = useState<TeamId | ''>('');
  const [person, setPerson] = useState('');
  const people = (dir.data?.staff ?? []).filter((s) => s.team === team && s.staffId !== me.staffId);
  return (
    <ReasonForm submitLabel={t('cmd.handoverSubmit')} busy={busy} error={error} onSubmit={(reason) => team && onSubmit({ toTeam: team, ...(person ? { toAssignee: person } : {}), reason })}>
      {dir.error ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, dir.error)}</p> : null}
      <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('cmd.handoverFrom', { team: teamLabel(t, detail.row.owningTeam) })}</p>
      <label className={fieldLabel}>
        {t('cmd.toTeam')}
        <select className={field} value={team} onChange={(e) => { setTeam(e.target.value as TeamId); setPerson(''); }} required>
          <option value="">{dir.data ? t('cmd.chooseTeam') : t('common.loading')}</option>
          {teams.map((x) => (
            <option key={x.teamId} value={x.teamId} disabled={x.teamId === detail.row.owningTeam}>{x.name}</option>
          ))}
        </select>
      </label>
      <label className={fieldLabel}>
        {t('cmd.toPerson')}
        <select className={field} value={person} onChange={(e) => setPerson(e.target.value)} disabled={!team}>
          <option value="">{t('cmd.anyoneInTeam')}</option>
          {people.map((s) => (
            <option key={s.staffId} value={s.staffId}>{s.name}</option>
          ))}
        </select>
      </label>
    </ReasonForm>
  );
}

function StatusForm({ detail, onSubmit, busy, error }: { detail: TicketDetail; onSubmit(to: CaseStatus, reason: string): void; busy: boolean; error: unknown }) {
  const t = useT();
  const options = detail.allowedStatuses.filter((s) => s !== detail.row.status && s !== 'closed');
  const [to, setTo] = useState<CaseStatus | ''>(options[0] ?? '');
  if (options.length === 0) return <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('cmd.noStatuses')}</p>;
  return (
    <ReasonForm submitLabel={t('cmd.statusSubmit')} busy={busy} error={error} onSubmit={(reason) => to && onSubmit(to, reason)}>
      <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('cmd.statusNow', { status: label(t, 'status', detail.row.status) })}</p>
      <label className={fieldLabel}>
        {t('cmd.newStatus')}
        <select className={field} value={to} onChange={(e) => setTo(e.target.value as CaseStatus)}>
          {options.map((s) => (
            <option key={s} value={s}>{label(t, 'status', s)}</option>
          ))}
        </select>
      </label>
    </ReasonForm>
  );
}

const pill = 'ark-focusable inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)] disabled:cursor-not-allowed disabled:opacity-50';
const pillPrimary = 'ark-focusable inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--ark-text-default)] px-3.5 text-[13px] text-[var(--ark-background)] disabled:cursor-not-allowed disabled:opacity-50';

const MORE: readonly { cmd: Extract<TicketCommand, 'escalate' | 'status' | 'close'>; key: MessageKey }[] = [
  { cmd: 'status', key: 'cmd.status' },
  { cmd: 'escalate', key: 'cmd.escalate' },
  { cmd: 'close', key: 'cmd.close' },
];

/**
 * Ownership as one line ("Owner: Guest Communication · nobody yet [Take it]" / "You own this ·
 * [Hand over] [Release]"), a pending handover inline, and the rarer commands under "More actions".
 * Every button is driven by `allowedCommands`; the dialogs are the same as before.
 */
export function Ownership({ detail, state, menuExtra }: { detail: TicketDetail; state: TicketDetailState; menuExtra?: (close: () => void) => ReactNode }) {
  const t = useT();
  const me = useSession();
  const [open, setOpen] = useState<Open>(null);
  const id = detail.row.ticketId;
  const r = detail.row;
  const can = (c: TicketCommand) => detail.allowedCommands.includes(c);
  const mine = r.assignee?.staffId === me.staffId;
  const closeDialog = (key: string) => {
    state.clearError(key);
    setOpen(null);
  };
  const runAndClose = (key: string, fn: () => Promise<unknown>) => {
    void state.run(key, fn).then((ok) => ok && setOpen(null));
  };
  const openDialog = (c: Exclude<Open, null>) => {
    state.clearError(c);
    setOpen(c);
  };
  const busy = (k: string) => state.pending.has(k);
  const more = MORE.filter((m) => can(m.cmd));
  const inlineErrors = (['claim', 'accept'] as const).filter((k) => state.errors[k]);
  const team = r.owningTeam ? teamLabel(t, r.owningTeam) : t('own.noTeam');

  const who = mine ? me.name : r.assignee?.name ?? null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span aria-hidden className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-medium ${who ? 'bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'bg-[var(--ark-background-tint)] text-[var(--ark-text-subtle)]'}`}>
          {who ? initials(who) : <Users size={13} />}
        </span>
        <p className="m-0 min-w-0 text-[14px]">
          {mine ? (
            <span className="font-medium">{t('who.you')}</span>
          ) : r.assignee ? (
            <>
              <span className="font-medium">{r.assignee.name}</span> <span className="text-[var(--ark-text-subtle)]">· {team}</span>
            </>
          ) : (
            <>
              <span className="font-medium">{team}</span> <span className="text-[var(--ark-text-subtle)]">· {t('own.unassigned')}</span>
            </>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {can('claim') && (
            <button type="button" className={pillPrimary} disabled={busy('claim')} onClick={() => void state.run('claim', () => staff().claim(id))}>
              {busy('claim') && <Spinner />}
              {t('own.take')}
            </button>
          )}
          {can('handover') && (
            <button type="button" className={pill} onClick={() => openDialog('handover')}>{t('cmd.handover')}</button>
          )}
          {can('release') && (
            <button type="button" className={pill} onClick={() => openDialog('release')}>{t('cmd.release')}</button>
          )}
        </div>
        <span className="flex-1" />
        <Menu
          label={t('own.more')}
          width="w-[240px]"
          triggerClass="ark-focusable grid h-8 w-8 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]"
          trigger={<MoreHorizontal size={18} aria-hidden />}
        >
          {(close) => (
            <>
              {more.map((m) => (
                <button
                  key={m.cmd}
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={() => {
                    close();
                    openDialog(m.cmd);
                  }}
                >
                  {t(m.key)}
                </button>
              ))}
              {more.length > 0 && menuExtra && <div className="my-1 border-t border-[var(--ark-divider)]" />}
              {menuExtra?.(close)}
            </>
          )}
        </Menu>
      </div>
      {(can('accept') || can('decline')) && (
        <div className="flex flex-wrap items-center gap-2 rounded-[14px] bg-[color-mix(in_srgb,var(--ark-brand)_22%,var(--ark-background))] px-3.5 py-2.5 text-[14px]">
          <span className="flex-1">{t('own.handoverWaiting')}</span>
          {can('accept') && (
            <button type="button" className={pillPrimary} disabled={busy('accept')} onClick={() => void state.run('accept', () => staff().accept(id))}>
              {busy('accept') && <Spinner />}
              {t('own.accept')}
            </button>
          )}
          {can('decline') && (
            <button type="button" className={pill} onClick={() => openDialog('decline')}>
              {t('own.decline')}
            </button>
          )}
        </div>
      )}
      {inlineErrors.map((k) => (
        <p key={k} role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, state.errors[k])}</p>
      ))}

      {open === 'release' && (
        <Dialog title={t('cmd.releaseTitle')} onClose={() => closeDialog('release')}>
          <ReasonForm submitLabel={t('cmd.release')} busy={busy('release')} error={state.errors.release} onSubmit={(why) => runAndClose('release', () => staff().release(id, why))} />
        </Dialog>
      )}
      {open === 'decline' && (
        <Dialog title={t('cmd.declineTitle')} onClose={() => closeDialog('decline')}>
          <ReasonForm submitLabel={t('cmd.decline')} busy={busy('decline')} error={state.errors.decline} onSubmit={(why) => runAndClose('decline', () => staff().decline(id, why))} />
        </Dialog>
      )}
      {open === 'handover' && (
        <Dialog title={t('cmd.handoverTitle')} onClose={() => closeDialog('handover')}>
          <HandoverForm detail={detail} busy={busy('handover')} error={state.errors.handover} onSubmit={(b) => runAndClose('handover', () => staff().handover(id, b))} />
        </Dialog>
      )}
      {open === 'escalate' && (
        <Dialog title={t('cmd.escalateTitle')} onClose={() => closeDialog('escalate')}>
          <p className="m-0 mb-3 text-[13px]">{t('cmd.escalateBody')}</p>
          <ErrorBlock e={state.errors.escalate} />
          <div className="mt-3 flex gap-2">
            <button type="button" className={btnPrimary} disabled={busy('escalate')} onClick={() => runAndClose('escalate', () => staff().escalate(id))}>
              {busy('escalate') && <Spinner />}
              {t('cmd.escalate')}
            </button>
            <button type="button" className={btn} onClick={() => closeDialog('escalate')}>
              {t('common.cancel')}
            </button>
          </div>
        </Dialog>
      )}
      {open === 'status' && (
        <Dialog title={t('cmd.statusTitle')} onClose={() => closeDialog('status')}>
          <StatusForm detail={detail} busy={busy('status')} error={state.errors.status} onSubmit={(to, why) => runAndClose('status', () => staff().changeStatus(id, { to, reason: why }))} />
        </Dialog>
      )}
      {open === 'close' && (
        <Dialog title={t('cmd.closeTitle')} onClose={() => closeDialog('close')}>
          <p className="m-0 mb-3 text-[13px] text-[var(--ark-text-subtle)]">{t('cmd.closeBody')}</p>
          <ReasonForm submitLabel={t('cmd.close')} busy={busy('close')} error={state.errors.close} onSubmit={(why) => runAndClose('close', () => staff().changeStatus(id, { to: 'closed', reason: why }))} />
        </Dialog>
      )}
    </div>
  );
}

