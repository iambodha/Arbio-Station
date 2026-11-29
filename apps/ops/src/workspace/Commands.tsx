import { useState, type FormEvent, type ReactNode } from 'react';
import type { TicketCommand, TicketDetail } from '@arbio-station/api-client';
import type { CaseStatus, TeamId } from '@arbio-station/tickets';
import { errorIssues, errorStatus, staff } from '../api';
import { useDirectory } from '../data/directory';
import { label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useSession } from '../session/session';
import { btn, btnPrimary, field, fieldLabel, Spinner, textarea } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import type { TicketDetailState } from './useTicketDetail';

/** Header buttons in a fixed order; `note` lives in the composer, not the header. */
export const HEADER_COMMANDS: readonly TicketCommand[] = ['claim', 'accept', 'decline', 'release', 'handover', 'escalate', 'status', 'close'];
const CMD_KEY: Record<TicketCommand, MessageKey> = {
  claim: 'cmd.claim',
  release: 'cmd.release',
  handover: 'cmd.handover',
  accept: 'cmd.accept',
  decline: 'cmd.decline',
  escalate: 'cmd.escalate',
  note: 'cmd.note',
  status: 'cmd.status',
  close: 'cmd.close',
};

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

/** The header's command buttons, driven by `allowedCommands`, and their dialogs. */
export function CommandBar({ detail, state }: { detail: TicketDetail; state: TicketDetailState }) {
  const t = useT();
  const [open, setOpen] = useState<Open>(null);
  const id = detail.row.ticketId;
  const allowed = HEADER_COMMANDS.filter((c) => detail.allowedCommands.includes(c));
  const closeDialog = (key: string) => {
    state.clearError(key);
    setOpen(null);
  };
  const runAndClose = (key: string, fn: () => Promise<unknown>) => {
    void state.run(key, fn).then((ok) => ok && setOpen(null));
  };

  const click = (c: TicketCommand) => {
    if (c === 'claim') void state.run('claim', () => staff().claim(id));
    else if (c === 'accept') void state.run('accept', () => staff().accept(id));
    else if (c !== 'note') {
      state.clearError(c);
      setOpen(c);
    }
  };

  const inlineErrors = (['claim', 'accept'] as const).filter((k) => state.errors[k]);

  return (
    <>
      {allowed.map((c) => {
        const p = state.pending.has(c);
        return (
          <button key={c} type="button" disabled={p} aria-busy={p} onClick={() => click(c)} className={c === 'claim' || c === 'accept' ? btnPrimary : btn}>
            {p && <Spinner />}
            {t(CMD_KEY[c])}
          </button>
        );
      })}
      {inlineErrors.map((k) => (
        <p key={k} role="alert" className="m-0 basis-full text-[13px] text-[var(--ark-red)]">
          {t(CMD_KEY[k])}: {errorMessage(t, state.errors[k])}
        </p>
      ))}
      {open === 'release' && (
        <Dialog title={t('cmd.releaseTitle')} onClose={() => closeDialog('release')}>
          <ReasonForm submitLabel={t('cmd.release')} busy={state.pending.has('release')} error={state.errors.release} onSubmit={(r) => runAndClose('release', () => staff().release(id, r))} />
        </Dialog>
      )}
      {open === 'decline' && (
        <Dialog title={t('cmd.declineTitle')} onClose={() => closeDialog('decline')}>
          <ReasonForm submitLabel={t('cmd.decline')} busy={state.pending.has('decline')} error={state.errors.decline} onSubmit={(r) => runAndClose('decline', () => staff().decline(id, r))} />
        </Dialog>
      )}
      {open === 'handover' && (
        <Dialog title={t('cmd.handoverTitle')} onClose={() => closeDialog('handover')}>
          <HandoverForm detail={detail} busy={state.pending.has('handover')} error={state.errors.handover} onSubmit={(b) => runAndClose('handover', () => staff().handover(id, b))} />
        </Dialog>
      )}
      {open === 'escalate' && (
        <Dialog title={t('cmd.escalateTitle')} onClose={() => closeDialog('escalate')}>
          <p className="m-0 mb-3 text-[13px]">{t('cmd.escalateBody')}</p>
          <ErrorBlock e={state.errors.escalate} />
          <div className="mt-3 flex gap-2">
            <button type="button" className={btnPrimary} disabled={state.pending.has('escalate')} onClick={() => runAndClose('escalate', () => staff().escalate(id))}>
              {state.pending.has('escalate') && <Spinner />}
              {t('cmd.escalate')}
            </button>
            <button type="button" className={btn} onClick={() => closeDialog('escalate')}>{t('common.cancel')}</button>
          </div>
        </Dialog>
      )}
      {open === 'status' && (
        <Dialog title={t('cmd.statusTitle')} onClose={() => closeDialog('status')}>
          <StatusForm detail={detail} busy={state.pending.has('status')} error={state.errors.status} onSubmit={(to, reason) => runAndClose('status', () => staff().changeStatus(id, { to, reason }))} />
        </Dialog>
      )}
      {open === 'close' && (
        <Dialog title={t('cmd.closeTitle')} onClose={() => closeDialog('close')}>
          <p className="m-0 mb-3 text-[13px] text-[var(--ark-text-subtle)]">{t('cmd.closeBody')}</p>
          <ReasonForm submitLabel={t('cmd.close')} busy={state.pending.has('close')} error={state.errors.close} onSubmit={(reason) => runAndClose('close', () => staff().changeStatus(id, { to: 'closed', reason }))} />
        </Dialog>
      )}
    </>
  );
}
