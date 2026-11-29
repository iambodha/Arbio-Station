import type { ProblemCategory } from '@arbio-station/contracts';
import type { LucideIcon } from 'lucide-react';
import { Bug, CircleHelp, CloudFog, Droplets, KeyRound, ShieldAlert, Sparkles, Thermometer, Volume2, WashingMachine, Wifi, X, Zap } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { invalidateCases } from '../guest-api/queries';
import { ensureConversation, newConversationRef, newTurnDraft, sendTurn, type TurnDraft, type TurnOutcome } from '../guest-api/turns';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { NotYet } from '../ui/NotYet';
import { TextLink } from '../ui/TextLink';
import { MAX_PHOTOS, usePhotoUploads } from './report/photos';

/** True when a turn's processing has not been confirmed (timeout/5xx OR `ack.processing === 'failed'`). */
export function isTurnOutcomePending(outcome: TurnOutcome | null): boolean {
  if (!outcome) return false;
  return outcome.kind === 'pending' || (outcome.kind === 'accepted' && outcome.ack.processing === 'failed');
}

/** Topics a guest can pick. Only a hint for central triage: the server decides category and priority. */
export const REPORT_CATEGORIES: readonly [ProblemCategory, LucideIcon][] = [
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
export const URGENCIES = ['urgent', 'today', 'can_wait'] as const;
type Urgency = (typeof URGENCIES)[number];
const STEPS = ['category', 'describe', 'tried', 'photos', 'urgency'] as const;
type Step = (typeof STEPS)[number];
const MAX_TEXT = 2000;
const MAX_TRIED = 10;
const INPUT =
  'ark-t-display-16 w-full border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)] focus:border-b-2';

/**
 * Report a problem (G-001, original intent restored): category (a hint) → what happened
 * (required) → what the guest already tried (their own words, no local self-fix rules) → photos
 * (optional) → how urgent (or the Emergency screen). Sent as ONE conversation turn: text.original
 * is exactly the guest's description; `report` carries {categoryHint, urgency, selfHelpTried}.
 * No local triage or priority. ?category=&text= pre-fill.
 */
export default function ReportProblem() {
  const t = useT();
  const id = useId();
  const { base } = useStay();
  const [params] = useSearchParams();
  const pre = REPORT_CATEGORIES.find(([c]) => c === params.get('category'))?.[0] ?? null;
  const [category, setCategory] = useState<ProblemCategory | null>(pre);
  const [step, setStep] = useState<Step>(pre ? 'describe' : 'category');
  const [text, setText] = useState(params.get('text') ?? '');
  const [touched, setTouched] = useState(false);
  const [tried, setTried] = useState<string[]>([]);
  const [triedInput, setTriedInput] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('today');
  const [tooMany, setTooMany] = useState(false);
  const [conversation] = useState(() => newConversationRef(getLocale()));
  const draft = useRef<TurnDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TurnOutcome | null>(null);
  const photos = usePhotoUploads(() => ensureConversation(conversation));
  const missingText = text.trim().length === 0;
  const hasFailedPhotos = photos.photos.some((p) => p.status === 'failed' || p.status === 'unavailable' || p.status === 'invalid');

  const go = (s: Step) => setStep(s);
  const back = (to: Step) => (
    <TextLink muted className="ark-t-display-14 self-start" onClick={() => go(to)}>
      ‹ {t('report.back')}
    </TextLink>
  );
  const stepLabel = (s: Step) => (
    <p className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('report.step', { n: STEPS.indexOf(s) + 1, total: STEPS.length })}</p>
  );

  const addTried = () => {
    const v = triedInput.trim().slice(0, 500);
    if (!v || tried.length >= MAX_TRIED) return;
    draft.current = null;
    setTried((list) => [...list, v]);
    setTriedInput('');
  };

  const send = (d: TurnDraft) => {
    setBusy(true);
    void sendTurn(conversation, d).then((o) => {
      setBusy(false);
      setOutcome(o);
      if (o.kind === 'accepted' && o.ack.processing !== 'failed') void invalidateCases();
      // Not stored (501 or a definite refusal): the next send may be a new, edited turn.
      if (o.kind === 'not_available' || o.kind === 'failed') draft.current = null;
    });
  };

  const submit = () => {
    // Photo upload failures are non-blocking: submit the guest's typed report + any uploaded attachmentIds.
    if (busy || !category || missingText || photos.uploading) return;
    // Frozen at the first send: every retry sends the same turnId, body and Idempotency-Key.
    draft.current ??= newTurnDraft({
      text,
      report: { categoryHint: category, urgency, ...(tried.length > 0 ? { selfHelpTried: tried } : {}) },
      ...(photos.attachmentIds.length > 0 ? { attachmentIds: photos.attachmentIds } : {}),
    });
    send(draft.current);
  };

  if (outcome && outcome.kind !== 'failed')
    return (
      <div className="flex flex-col">
        <h1 className="ark-t-display-40">{t('report.title')}</h1>
        <Result outcome={outcome} base={base} busy={busy} onRetry={() => draft.current && send(draft.current)} />
      </div>
    );

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">{t('report.title')}</h1>
      <p className="ark-t-display-14 mt-3">
        <TextLink to={`${base}/emergency`} className="text-red">
          {t('report.emergencyLink')}
        </TextLink>
      </p>

      {step === 'category' && (
        <section className="mt-10 flex flex-col gap-2" aria-labelledby={`${id}-c`}>
          {stepLabel('category')}
          <h2 id={`${id}-c`} className="ark-t-display-20">
            {t('report.category.question')}
          </h2>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
            {REPORT_CATEGORIES.map(([c, Icon]) => (
              <li key={c}>
                <button
                  type="button"
                  aria-pressed={category === c}
                  onClick={() => {
                    draft.current = null;
                    setCategory(c);
                    go('describe');
                  }}
                  className="ark-focusable ark-t-display-16 flex w-full items-center gap-3 rounded-sm py-3 text-left hover:underline"
                >
                  <Icon aria-hidden size={20} strokeWidth={1.5} className="shrink-0" />
                  {t(`report.category.${c}`)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {step === 'describe' && category && (
        <form
          className="mt-10 flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!missingText) go('tried');
          }}
        >
          {back('category')}
          {stepLabel('describe')}
          <h2 className="ark-t-display-20">{t(`report.category.${category}`)}</h2>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-text`} className="ark-t-display-16">
              {t('report.describe.label')}
            </label>
            <textarea
              id={`${id}-text`}
              value={text}
              rows={3}
              maxLength={MAX_TEXT}
              onChange={(e) => {
                draft.current = null;
                setText(e.target.value);
              }}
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
          <div>
            <Button type="submit">{t('report.continue')}</Button>
          </div>
        </form>
      )}

      {step === 'tried' && (
        <section className="mt-10 flex flex-col gap-6" aria-labelledby={`${id}-t`}>
          {back('describe')}
          {stepLabel('tried')}
          <div className="flex flex-col gap-2">
            <h2 id={`${id}-t`} className="ark-t-display-20">
              {t('report.tried.title')}
            </h2>
            <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('report.tried.help')}</p>
          </div>
          {tried.length > 0 && (
            <ul className="flex flex-col gap-2" aria-label={t('report.tried.list')}>
              {tried.map((x, i) => (
                <li key={`${i}:${x}`} className="ark-t-display-16 flex items-center justify-between gap-3 border-b border-[var(--ark-divider)] pb-2">
                  <span>{x}</span>
                  <button
                    type="button"
                    onClick={() => {
                      draft.current = null;
                      setTried((list) => list.filter((_, j) => j !== i));
                    }}
                    aria-label={t('report.tried.remove', { text: x })}
                    className="ark-focusable grid size-8 shrink-0 place-items-center rounded-full hover:bg-[var(--ark-divider)]"
                  >
                    <X aria-hidden size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tried.length < MAX_TRIED ? (
            <form
              className="flex items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                addTried();
              }}
            >
              <div className="flex flex-1 flex-col gap-1">
                <label htmlFor={`${id}-tried`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">
                  {t('report.tried.label')}
                </label>
                <input
                  id={`${id}-tried`}
                  value={triedInput}
                  maxLength={500}
                  onChange={(e) => setTriedInput(e.target.value)}
                  placeholder={t('report.tried.placeholder')}
                  className={INPUT}
                />
              </div>
              <Button type="submit" variant="outline" disabled={!triedInput.trim()}>
                {t('report.tried.add')}
              </Button>
            </form>
          ) : (
            <p className="ark-t-display-14">{t('report.tried.max', { n: MAX_TRIED })}</p>
          )}
          <div>
            <Button
              onClick={() => {
                addTried();
                go('photos');
              }}
            >
              {t('report.continue')}
            </Button>
          </div>
        </section>
      )}

      {step === 'photos' && (
        <section className="mt-10 flex flex-col gap-4" aria-labelledby={`${id}-p`}>
          {back('tried')}
          {stepLabel('photos')}
          <h2 id={`${id}-p`} className="ark-t-display-20">
            {t('report.photos.title')}
          </h2>
          {photos.photos.length < MAX_PHOTOS && (
            <div>
              <input
                id={`${id}-file`}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                multiple
                className="peer sr-only"
                onChange={(e) => {
                  draft.current = null;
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
                    <span
                      className="ark-t-display-14 text-[var(--ark-text-subtle)]"
                      role={p.status === 'failed' || p.status === 'invalid' || p.status === 'unavailable' ? 'alert' : undefined}
                    >
                      {p.status === 'uploading' && (
                        <>
                          <progress value={p.progress} max={1} className="mr-2 h-1 w-20 align-middle accent-[var(--ark-text-default)]" aria-label={t('report.photos.uploading')} />
                          {t('report.photos.progress', { pct: Math.round(p.progress * 100) })}
                        </>
                      )}
                      {p.status === 'done' && t('report.photos.done')}
                      {p.status === 'failed' && t('report.photos.failed')}
                      {p.status === 'unavailable' && t('report.photos.notYet')}
                      {p.status === 'invalid' && t(p.problem === 'size' ? 'report.photos.tooBig' : 'report.photos.wrongType')}
                    </span>
                  </span>
                  {p.status === 'failed' && (
                    <TextLink
                      onClick={() => {
                        draft.current = null;
                        photos.retry(p.key);
                      }}
                    >
                      {t('report.photos.retry')}
                    </TextLink>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      draft.current = null;
                      photos.remove(p.key);
                    }}
                    aria-label={t('report.photos.remove', { name: p.file.name || t('report.photos.unnamed') })}
                    className="ark-focusable grid size-8 shrink-0 place-items-center rounded-full hover:bg-[var(--ark-divider)]"
                  >
                    <X aria-hidden size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {hasFailedPhotos && (
            <p role="status" className="ark-t-display-14 text-[var(--ark-text-subtle)]">
              {t('report.photos.skippedWarning')}
            </p>
          )}
          <div>
            <Button
              disabled={photos.uploading}
              onClick={() => {
                if (!photos.uploading) go('urgency');
              }}
            >
              {photos.uploading ? t('report.photos.wait') : t('report.continue')}
            </Button>
          </div>
        </section>
      )}

      {step === 'urgency' && (
        <section className="mt-10 flex flex-col gap-6">
          {back('photos')}
          {stepLabel('urgency')}
          <fieldset className="flex flex-col">
            <legend className="ark-t-display-20 mb-3">{t('report.urgency.title')}</legend>
            {URGENCIES.map((u) => (
              <label key={u} className="flex cursor-pointer gap-3 border-b border-[var(--ark-divider)] py-4 last:border-b-0">
                <input
                  type="radio"
                  name={`${id}-urgency`}
                  value={u}
                  checked={urgency === u}
                  onChange={() => {
                    draft.current = null;
                    setUrgency(u);
                  }}
                  className="ark-focusable mt-1.5 accent-[var(--ark-text-default)]"
                />
                <span className="flex flex-col">
                  <span className="ark-t-display-16">{t(`report.urgency.${u}`)}</span>
                  <span className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t(`report.urgency.${u}.help`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="ark-t-display-14">
            <TextLink to={`${base}/emergency`} className="text-red">
              {t('report.urgency.emergency')}
            </TextLink>
          </p>
          {hasFailedPhotos && (
            <p role="status" className="ark-t-display-14 text-[var(--ark-text-subtle)]">
              {t('report.photos.skippedWarning')}
            </p>
          )}
          {outcome?.kind === 'failed' && (
            <p role="alert" className="ark-t-display-14">
              {t('report.error')}
            </p>
          )}
          <div>
            <Button size="lg" onClick={submit} disabled={busy}>
              {busy ? t('report.sending') : t('report.submit')}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

function Result({ outcome, base, busy, onRetry }: { outcome: TurnOutcome; base: string; busy: boolean; onRetry(): void }) {
  const t = useT();
  if (isTurnOutcomePending(outcome))
    return (
      <section role="alert" className="mt-10 flex flex-col gap-3">
        <p className="ark-t-display-24">{t('report.result.pending.title')}</p>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('report.result.pending.body')}</p>
        <div className="mt-2">
          <Button onClick={onRetry} disabled={busy}>
            {busy ? t('report.sending') : t('report.result.retry')}
          </Button>
        </div>
      </section>
    );
  if (outcome.kind === 'accepted') {
    // Link only to an id the API returned; otherwise say where it will show up.
    const caseId = outcome.ack.caseIds[0];
    return (
      <section role="status" className="mt-10 flex flex-col gap-3">
        <p className="ark-t-display-24">{t('report.result.received.title')}</p>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('report.result.received.body')}</p>
        {caseId ? (
          <TextLink to={`${base}/issues/${encodeURIComponent(caseId)}`} className="ark-t-display-16 mt-2 self-start">
            {t('report.result.open')}
          </TextLink>
        ) : (
          <>
            <p className="ark-t-display-16">{t('report.result.later')}</p>
            <TextLink to={`${base}/issues`} className="ark-t-display-16 mt-2 self-start">
              {t('report.result.issues')}
            </TextLink>
          </>
        )}
      </section>
    );
  }
  return (
    <div className="mt-6">
      <NotYet message={t('report.result.notYet.title')} nothingSent />
    </div>
  );
}
