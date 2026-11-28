import type { CaseCategory } from '@arbio-station/voice-protocol';
import { Bug, CircleHelp, KeyRound, ShieldAlert, Sparkles, Thermometer, Volume2, WashingMachine, Wifi, X, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { clients } from '../clients';
import type { NewCaseInput, UploadRef } from '../clients/types';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';
import { selfFixSteps } from './issues/selfFix';

const CATEGORIES: [CaseCategory, LucideIcon][] = [
  ['heating-hot-water', Thermometer], ['internet-tv', Wifi], ['access', KeyRound], ['electricity', Zap], ['cleanliness', Sparkles],
  ['appliance', WashingMachine], ['noise-neighbours', Volume2], ['pests', Bug], ['safety', ShieldAlert], ['other', CircleHelp],
];
const URGENCIES = ['urgent', 'today', 'can_wait'] as const;
type Urgency = (typeof URGENCIES)[number];
type Step = 'category' | 'fix' | 'fixed' | 'photos' | 'urgency';
const INPUT = 'ark-t-display-16 border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)] focus:border-b-2';

/** Spec §5: category → self-fix → photos → urgency → case at "reported". Home chips can pre-fill with ?category=&text=. */
export default function ReportProblem() {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const { stay, reservationId } = useStay();
  const [params] = useSearchParams();
  const pre = CATEGORIES.find(([c]) => c === params.get('category'))?.[0];
  const [category, setCategory] = useState<CaseCategory | null>(pre ?? null);
  const [text, setText] = useState(params.get('text') ?? '');
  const [step, setStep] = useState<Step>(() => (!pre ? 'category' : selfFixSteps(pre, stay).length ? 'fix' : 'photos'));
  const [photos, setPhotos] = useState<UploadRef[]>([]);
  const [uploading, setUploading] = useState(0);
  const [urgency, setUrgency] = useState<Urgency>(pre === 'safety' ? 'urgent' : 'today');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [uploadError, setUploadError] = useState(false);

  const fixes = category ? selfFixSteps(category, stay) : [];
  const pick = (c: CaseCategory) => {
    setCategory(c);
    if (c === 'safety') setUrgency('urgent');
    setStep(selfFixSteps(c, stay).length ? 'fix' : 'photos');
  };
  const back = (to: Step) => <TextLink muted className="ark-t-display-14 self-start" onClick={() => setStep(to)}>‹ {t('report.back')}</TextLink>;

  const addFiles = (files: FileList | null) => {
    setUploadError(false);
    for (const f of Array.from(files ?? [])) {
      setUploading(n => n + 1);
      clients.upload.upload(f).then(r => setPhotos(p => [...p, r]), () => setUploadError(true)).finally(() => setUploading(n => n - 1));
    }
  };
  const remove = (p: UploadRef) => { setPhotos(ps => ps.filter(x => x.id !== p.id)); URL.revokeObjectURL(p.url); };

  const submit = () => {
    if (!category || busy) return;
    setBusy(true); setError(false);
    const input: NewCaseInput = {
      reservationId, category, photos, urgency, selfFixTried: fixes.map(f => f.id),
      description: text.trim() || t(`report.category.${category}`),
    };
    clients.tickets.createCase(input).then(
      c => navigate(`/s/${reservationId}/issues/${c.id}`),
      () => { setError(true); setBusy(false); },
    );
  };

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">{t('report.title')}</h1>
      <p className="ark-t-display-14 mt-3">
        <TextLink to={`/s/${reservationId}/emergency`} className="text-red">{t('report.emergencyLink')}</TextLink>
      </p>

      {step === 'category' && (
        <section className="mt-10 flex flex-col" aria-labelledby={`${id}-c`}>
          <h2 id={`${id}-c`} className="ark-t-display-20">{t('report.category.question')}</h2>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
            {CATEGORIES.map(([c, Icon]) => (
              <li key={c}>
                <button type="button" onClick={() => pick(c)} aria-pressed={category === c}
                  className="ark-focusable ark-t-display-16 flex w-full items-center gap-3 rounded-sm py-3 text-left hover:underline">
                  <Icon aria-hidden size={20} strokeWidth={1.5} className="shrink-0" />{t(`report.category.${c}`)}
                </button>
              </li>
            ))}
          </ul>
          <form className="mt-8 flex flex-col gap-4" onSubmit={e => { e.preventDefault(); if (text.trim()) { setCategory('other'); setStep('photos'); } }}>
            <label htmlFor={`${id}-free`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('report.free.label')}</label>
            <input id={`${id}-free`} value={text} onChange={e => setText(e.target.value)} placeholder={t('report.free.placeholder')} className={INPUT} />
            {text.trim() && <div><Button type="submit">{t('report.continue')}</Button></div>}
          </form>
        </section>
      )}

      {step === 'fix' && category && (
        <section className="mt-10 flex flex-col gap-6" aria-labelledby={`${id}-f`}>
          {back('category')}
          <h2 id={`${id}-f`} className="ark-t-display-20">{t('report.fix.title', { category: t(`report.category.${category}`) })}</h2>
          <ol className="flex flex-col">
            {fixes.map((f, i) => (
              <li key={f.id} className="ark-t-display-16 flex gap-4 border-b border-[var(--ark-divider)] py-4 last:border-b-0">
                <span className="ark-t-mono-12uc mt-1 text-[var(--ark-text-subtle)]">{i + 1}</span>{f.text}
              </li>
            ))}
          </ol>
          <p className="ark-t-display-18">{t('report.fix.question')}</p>
          <div className="ark-t-display-16 flex items-center gap-5">
            <Button onClick={() => setStep('fixed')}>{t('report.fix.yes')}</Button>
            <TextLink onClick={() => setStep('photos')}>{t('report.fix.no')}</TextLink>
          </div>
        </section>
      )}

      {step === 'fixed' && (
        <section className="mt-10 flex flex-col gap-3" role="status">
          <p className="ark-t-display-24">{t('report.fixed.title')}</p>
          <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('report.fixed.body')}</p>
          <TextLink to={`/s/${reservationId}`} className="ark-t-display-16 mt-4 self-start">{t('report.fixed.home')}</TextLink>
        </section>
      )}

      {step === 'photos' && category && (
        <section className="mt-10 flex flex-col gap-6" aria-labelledby={`${id}-p`}>
          {back(fixes.length ? 'fix' : 'category')}
          <h2 id={`${id}-p`} className="ark-t-display-20">{t('report.photos.title')}</h2>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-d`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('report.describe.label')}</label>
            <input id={`${id}-d`} value={text} onChange={e => setText(e.target.value)} placeholder={t('report.describe.placeholder')} className={INPUT} />
          </div>
          <div>
            <input id={`${id}-file`} type="file" accept="image/*,video/*" capture="environment" multiple className="peer sr-only"
              onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <label htmlFor={`${id}-file`} className="ark-t-display-16 cursor-pointer rounded-sm underline underline-offset-4 decoration-[var(--ark-divider-strong)] hover:decoration-current peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2">
              {t('report.photos.add')}
            </label>
            {uploading > 0 && <span role="status" className="ark-t-display-14 ml-3 text-[var(--ark-text-subtle)]">{t('report.photos.uploading')}</span>}
            {uploadError && <p role="alert" className="ark-t-display-14 mt-2">{t('report.photos.error')}</p>}
          </div>
          {photos.length > 0 && (
            <ul className="flex flex-wrap gap-3" aria-label={t('report.photos.list')}>
              {photos.map(p => (
                <li key={p.id} className="relative">
                  {p.kind === 'video'
                    ? <video src={p.url} muted className="h-20 w-20 rounded-md object-cover" aria-label={p.name} />
                    : <img src={p.url} alt={p.name} className="h-20 w-20 rounded-md object-cover" />}
                  <button type="button" onClick={() => remove(p)} aria-label={t('report.photos.remove', { name: p.name })}
                    className="ark-focusable absolute -top-2 -right-2 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--ark-text-default)] text-[var(--ark-background)]">
                    <X aria-hidden size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div><Button onClick={() => setStep('urgency')} disabled={uploading > 0}>{t('report.continue')}</Button></div>
        </section>
      )}

      {step === 'urgency' && category && (
        <section className="mt-10 flex flex-col gap-6">
          {back('photos')}
          <fieldset className="flex flex-col">
            <legend className="ark-t-display-20 mb-3">{t('report.urgency.title')}</legend>
            {URGENCIES.map(u => (
              <label key={u} className="flex cursor-pointer gap-3 border-b border-[var(--ark-divider)] py-4 last:border-b-0">
                <input type="radio" name="urgency" value={u} checked={urgency === u} onChange={() => setUrgency(u)} className="ark-focusable mt-1.5 accent-[var(--ark-text-default)]" />
                <span className="flex flex-col">
                  <span className="ark-t-display-16">{t(`report.urgency.${u}`)}</span>
                  <span className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t(`report.urgency.${u}.help`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div><Button size="lg" onClick={submit} disabled={busy}>{busy ? t('report.sending') : t('report.submit')}</Button></div>
        </section>
      )}

      {error && <p role="alert" className="ark-t-display-14 mt-4">{t('report.error')}</p>}
    </div>
  );
}
