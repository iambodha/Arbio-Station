import type { Category } from '@arbio-station/tickets';
import { Button, TextLink } from '@arbio-station/ui';
import type { LucideIcon } from 'lucide-react';
import { Bug, CircleHelp, CloudFog, Droplets, KeyRound, ShieldAlert, Sparkles, Thermometer, Volume2, WashingMachine, Wifi, X, Zap } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { guestApi, newIntentId } from '../api/guest';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { MAX_PHOTOS, usePhotoUploads } from './report/photos';

/** Categories a guest can pick (a subset of the core's Category; the core triages the rest). */
export const REPORT_CATEGORIES: readonly [Category, LucideIcon][] = [
  ['heating_hot_water', Thermometer],
  ['water', Droplets],
  ['power', Zap],
  ['internet', Wifi],
  ['access', KeyRound],
  ['cleaning', Sparkles],
  ['equipment', WashingMachine],
  ['noise', Volume2],
  ['pests', Bug],
  ['mould_damp', CloudFog],
  ['safety', ShieldAlert],
  ['other', CircleHelp],
];
const INPUT =
  'ark-t-display-16 w-full border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)] focus:border-b-2';
const MAX_TEXT = 2000;

/** Report a problem: category → description and photos → POST /guest/reports → the new issue. ?category=&text= pre-fill. */
export default function ReportProblem() {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const { reservationId, tickets } = useStay();
  const [params] = useSearchParams();
  const pre = REPORT_CATEGORIES.find(([c]) => c === params.get('category'))?.[0] ?? null;
  const [category, setCategory] = useState<Category | null>(pre);
  const [text, setText] = useState(params.get('text') ?? '');
  const [intentId] = useState(newIntentId); // one id per form: a resend is a duplicate, not a second ticket
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [tooMany, setTooMany] = useState(false);
  const [touched, setTouched] = useState(false);
  const photos = usePhotoUploads();
  const missingText = text.trim().length === 0;

  const submit = () => {
    setTouched(true);
    if (!category || missingText || busy || photos.uploading || photos.blocked) return;
    setBusy(true);
    setError(false);
    guestApi()
      .report({ intentId, category, description: text.trim().slice(0, MAX_TEXT), ...(photos.attachmentIds.length ? { attachmentIds: photos.attachmentIds } : {}) })
      .then(
        (r) => {
          void tickets.refresh();
          navigate(`/s/${reservationId}/issues/${encodeURIComponent(r.ticketId)}`, { replace: true });
        },
        () => {
          setError(true);
          setBusy(false);
        },
      );
  };

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">{t('report.title')}</h1>
      <p className="ark-t-display-14 mt-3">
        <TextLink to={`/s/${reservationId}/emergency`} className="text-red">
          {t('report.emergencyLink')}
        </TextLink>
      </p>

      {!category ? (
        <section className="mt-10 flex flex-col" aria-labelledby={`${id}-c`}>
          <h2 id={`${id}-c`} className="ark-t-display-20">
            {t('report.category.question')}
          </h2>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
            {REPORT_CATEGORIES.map(([c, Icon]) => (
              <li key={c}>
                <button
                  type="button"
                  onClick={() => setCategory(c)}
                  className="ark-focusable ark-t-display-16 flex w-full items-center gap-3 rounded-sm py-3 text-left hover:underline"
                >
                  <Icon aria-hidden size={20} strokeWidth={1.5} className="shrink-0" />
                  {t(`report.category.${c}`)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <form
          className="mt-10 flex flex-col gap-6"
          noValidate
          aria-labelledby={`${id}-d`}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <TextLink muted className="ark-t-display-14 self-start" onClick={() => setCategory(null)}>
            ‹ {t('report.back')}
          </TextLink>
          <h2 id={`${id}-d`} className="ark-t-display-20">
            {t(`report.category.${category}`)}
          </h2>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-text`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">
              {t('report.describe.label')}
            </label>
            <textarea
              id={`${id}-text`}
              value={text}
              rows={3}
              maxLength={MAX_TEXT}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('report.describe.placeholder')}
              aria-invalid={touched && missingText}
              aria-describedby={touched && missingText ? `${id}-text-err` : undefined}
              className={`${INPUT} resize-y`}
            />
            {touched && missingText && (
              <p id={`${id}-text-err`} role="alert" className="ark-t-display-14">
                {t('report.describe.required')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-3">
            <p className="ark-t-display-16">{t('report.photos.title')}</p>
            {photos.photos.length < MAX_PHOTOS && (
              <div>
                <input
                  id={`${id}-file`}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  multiple
                  className="peer sr-only"
                  onChange={(e) => {
                    setTooMany(photos.add(Array.from(e.target.files ?? [])));
                    e.target.value = '';
                  }}
                />
                <label
                  htmlFor={`${id}-file`}
                  className="ark-t-display-16 cursor-pointer rounded-sm underline decoration-[var(--ark-divider-strong)] underline-offset-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 hover:decoration-current"
                >
                  {t('report.photos.add')}
                </label>
                <span className="ark-t-display-14 ml-3 text-[var(--ark-text-subtle)]">{t('report.photos.limits', { n: MAX_PHOTOS })}</span>
              </div>
            )}
            {tooMany && (
              <p role="alert" className="ark-t-display-14">
                {t('report.photos.tooMany', { n: MAX_PHOTOS })}
              </p>
            )}
            {photos.photos.length > 0 && (
              <ul className="flex flex-col gap-3" aria-label={t('report.photos.list')}>
                {photos.photos.map((p) => (
                  <li key={p.key} className="flex items-center gap-3">
                    {p.preview ? (
                      <img src={p.preview} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" />
                    ) : (
                      <span aria-hidden className="h-14 w-14 shrink-0 rounded-md bg-[var(--ark-divider)]" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="ark-t-display-14 truncate">{p.file.name || t('report.photos.unnamed')}</span>
                      <span className="ark-t-display-14 text-[var(--ark-text-subtle)]" role={p.status === 'failed' || p.status === 'invalid' ? 'alert' : undefined}>
                        {p.status === 'uploading' && (
                          <>
                            <progress value={p.progress} max={1} className="mr-2 h-1 w-20 align-middle accent-[var(--ark-text-default)]" aria-label={t('report.photos.uploading')} />
                            {t('report.photos.progress', { pct: Math.round(p.progress * 100) })}
                          </>
                        )}
                        {p.status === 'done' && t('report.photos.done')}
                        {p.status === 'failed' && t('report.photos.failed')}
                        {p.status === 'invalid' && t(p.problem === 'size' ? 'report.photos.tooBig' : 'report.photos.wrongType')}
                      </span>
                    </span>
                    {p.status === 'failed' && <TextLink onClick={() => photos.retry(p.key)}>{t('report.photos.retry')}</TextLink>}
                    <button
                      type="button"
                      onClick={() => photos.remove(p.key)}
                      aria-label={t('report.photos.remove', { name: p.file.name || t('report.photos.unnamed') })}
                      className="ark-focusable grid size-8 shrink-0 place-items-center rounded-full hover:bg-[var(--ark-divider)]"
                    >
                      <X aria-hidden size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {photos.blocked && (
            <p role="alert" className="ark-t-display-14">
              {t('report.photos.blocked')}
            </p>
          )}
          {error && (
            <p role="alert" className="ark-t-display-14">
              {t('report.error')}
            </p>
          )}
          <div>
            <Button type="submit" size="lg" disabled={busy || photos.uploading}>
              {busy ? t('report.sending') : photos.uploading ? t('report.photos.wait') : t('report.submit')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
