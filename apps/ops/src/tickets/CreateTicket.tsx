import { useRef, useState, type FormEvent } from 'react';
import type { ReservationSummary } from '@arbio-station/api-client';
import type { Category, Priority, TeamId } from '@arbio-station/tickets';
import { newRequestId, staff } from '../api';
import { useBuildingList } from '../data/directory';
import { bytes, label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import { ReservationPicker } from '../reservations/ReservationPicker';
import { btn, btnPrimary, field, fieldLabel, Spinner, textarea } from '../ui/chips';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errors';
import { PRIORITIES, TEAMS } from './query';

export const CATEGORIES: readonly Category[] = [
  'heating_hot_water',
  'water',
  'power',
  'access',
  'cleaning',
  'equipment',
  'internet',
  'safety',
  'pests',
  'mould_damp',
  'noise',
  'double_booking',
  'stay_change',
  'compensation',
  'relocation',
  'parking',
  'item_request',
  'other',
];

/** Upload types the API accepts (CONTRACTS.md §1), ≤ 10 MB each. */
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] as const;
export const MAX_UPLOAD = 10 * 1024 * 1024;

export function checkFile(f: File): 'type' | 'size' | null {
  if (!(UPLOAD_TYPES as readonly string[]).includes(f.type)) return 'type';
  if (f.size > MAX_UPLOAD) return 'size';
  return null;
}

type Scope = 'reservation' | 'building';
type Phase = { kind: 'edit' } | { kind: 'saving' } | { kind: 'uploading'; ticketId: string; done: number } | { kind: 'uploadFailed'; ticketId: string; error: unknown; failed: string[] };

/** Staff create a ticket by hand (`POST /tickets`), then attach photos to it. */
export function CreateTicketDialog({ onClose, onCreated, initialReservation = null }: { onClose(): void; onCreated(ticketId: string): void; initialReservation?: ReservationSummary | null }) {
  const t = useT();
  const buildings = useBuildingList();
  const requestId = useRef(newRequestId());
  const [scope, setScope] = useState<Scope>('reservation');
  const [reservation, setReservation] = useState<ReservationSummary | null>(initialReservation);
  const [buildingId, setBuildingId] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<Category | ''>('');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [team, setTeam] = useState<TeamId | ''>('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' });

  const where = scope === 'reservation' ? !!reservation : !!buildingId;
  const ready = where && title.trim().length > 0 && category !== '' && description.trim().length > 0;
  const busy = phase.kind === 'saving' || phase.kind === 'uploading';

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const ok: File[] = [];
    const bad: string[] = [];
    for (const f of Array.from(list)) {
      const why = checkFile(f);
      if (why) bad.push(t(why === 'type' ? 'create.fileType' : 'create.fileSize', { name: f.name }));
      else ok.push(f);
    }
    setFiles((prev) => [...prev, ...ok].slice(0, 10));
    setFileError(bad.length ? bad.join(' ') : null);
  };

  const upload = async (ticketId: string, list: File[]) => {
    const failed: string[] = [];
    let lastError: unknown = null;
    for (const [i, f] of list.entries()) {
      setPhase({ kind: 'uploading', ticketId, done: i });
      try {
        await staff().uploadAttachment(ticketId, f, f.type, f.name);
      } catch (e) {
        failed.push(f.name);
        lastError = e;
      }
    }
    if (failed.length) {
      setFiles(list.filter((f) => failed.includes(f.name)));
      setPhase({ kind: 'uploadFailed', ticketId, error: lastError, failed });
    } else onCreated(ticketId);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setPhase({ kind: 'saving' });
    setError(null);
    try {
      const { ticketId } = await staff().createTicket({
        requestId: requestId.current,
        title: title.trim(),
        description: description.trim(),
        category: category as Category,
        ...(priority ? { priority } : {}),
        ...(team ? { owningTeam: team } : {}),
        ...(scope === 'reservation' && reservation ? { reservationId: reservation.reservationId, unitId: reservation.unitId } : {}),
        ...(scope === 'building' ? { buildingId } : {}),
      });
      if (files.length) await upload(ticketId, files);
      else onCreated(ticketId);
    } catch (err) {
      setError(err);
      setPhase({ kind: 'edit' });
    }
  };

  if (phase.kind === 'uploadFailed')
    return (
      <Dialog title={t('create.title')} onClose={() => onCreated(phase.ticketId)}>
        <p className="mb-2 text-[13px]">{t('create.createdButUpload', { id: phase.ticketId })}</p>
        <p role="alert" className="mb-4 text-[13px] text-[var(--ark-red)]">
          {phase.failed.join(', ')}: {errorMessage(t, phase.error)}
        </p>
        <div className="flex gap-2">
          <button type="button" className={btnPrimary} onClick={() => void upload(phase.ticketId, files)}>{t('create.retryUpload')}</button>
          <button type="button" className={btn} onClick={() => onCreated(phase.ticketId)}>{t('create.openTicket')}</button>
        </div>
      </Dialog>
    );

  return (
    <Dialog title={t('create.title')} onClose={busy ? () => undefined : onClose} wide>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-busy={busy}>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-xs text-[var(--ark-text-subtle)]">{t('create.where')}</legend>
          <div role="radiogroup" className="flex gap-4 text-[13px]">
            {(['reservation', 'building'] as const).map((s) => (
              <label key={s} className="inline-flex items-center gap-1.5">
                <input type="radio" name="scope" className="ark-focusable" checked={scope === s} onChange={() => setScope(s)} />
                {t(s === 'reservation' ? 'create.scopeReservation' : 'create.scopeBuilding')}
              </label>
            ))}
          </div>
          {scope === 'reservation' ? (
            <ReservationPicker value={reservation} onChange={setReservation} autoFocus />
          ) : (
            <label className={fieldLabel}>
              {t('create.building')}
              <select className={field} value={buildingId} onChange={(e) => setBuildingId(e.target.value)} required>
                <option value="">{t('create.chooseBuilding')}</option>
                {(buildings.data ?? []).map((b) => (
                  <option key={b.buildingId} value={b.buildingId}>{b.name} · {b.city}</option>
                ))}
              </select>
              {buildings.error ? <span role="alert" className="text-[var(--ark-red)]">{errorMessage(t, buildings.error)}</span> : null}
            </label>
          )}
        </fieldset>
        <label className={fieldLabel}>
          {t('create.ticketTitle')}
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className={fieldLabel}>
            {t('create.category')}
            <select className={field} value={category} onChange={(e) => setCategory(e.target.value as Category)} required>
              <option value="">{t('create.chooseCategory')}</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{label(t, 'category', c)}</option>
              ))}
            </select>
          </label>
          <label className={fieldLabel}>
            {t('create.priority')}
            <select className={field} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              <option value="">{t('create.priorityAuto')}</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>{label(t, 'priority', p)}</option>
              ))}
            </select>
          </label>
          <label className={fieldLabel}>
            {t('create.team')}
            <select className={field} value={team} onChange={(e) => setTeam(e.target.value as TeamId)}>
              <option value="">{t('create.teamAuto')}</option>
              {TEAMS.map((x) => (
                <option key={x} value={x}>{teamLabel(t, x)}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="-mt-2 text-[11px] text-[var(--ark-text-subtle)]">{t('create.priorityHint')}</p>
        <label className={fieldLabel}>
          {t('create.description')}
          <textarea className={textarea} rows={5} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} required />
        </label>
        <div className="flex flex-col gap-1.5">
          <label className={fieldLabel}>
            {t('create.photos')}
            <input type="file" accept={UPLOAD_TYPES.join(',')} multiple className="text-[13px]" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          </label>
          {fileError && <p role="alert" className="text-[13px] text-[var(--ark-red)]">{fileError}</p>}
          {files.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center gap-2">
                  <span className="truncate">{f.name}</span>
                  <span className="text-[var(--ark-text-subtle)]">{bytes(f.size)}</span>
                  <button type="button" className="ark-focusable text-[var(--ark-text-subtle)] underline" onClick={() => setFiles((p) => p.filter((_, j) => j !== i))} aria-label={t('create.removeFile', { name: f.name })}>
                    {t('common.remove')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {error ? <p role="alert" className="text-[13px] text-[var(--ark-red)]">{errorMessage(t, error)}</p> : null}
        <div className="flex items-center gap-2">
          <button type="submit" className={btnPrimary} disabled={!ready || busy}>
            {busy && <Spinner />}
            {phase.kind === 'uploading' ? t('create.uploading', { done: phase.done + 1, total: files.length }) : phase.kind === 'saving' ? t('common.saving') : t('create.submit')}
          </button>
          <button type="button" className={btn} onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
        </div>
      </form>
    </Dialog>
  );
}
