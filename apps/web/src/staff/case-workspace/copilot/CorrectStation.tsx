import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../ui/Button';
import { getClient } from '../../client';
import type { Feedback } from '../../types';

const KINDS: [Feedback['kind'], string][] = [
  ['wrong_recommendation', 'Wrong recommendation'], ['missing_evidence', 'Missing evidence'],
  ['wrong_fact', 'Wrong fact'], ['wrong_tone', 'Wrong tone'],
];
const FIELD = 'ark-focusable ark-t-display-14 w-full rounded-md border border-[var(--ark-divider-strong)] bg-transparent px-2 py-1.5 text-[var(--ark-text-default)]';
const LABEL = 'flex flex-col gap-1 ark-t-display-14 text-[var(--ark-text-subtle)]';

/** Native <dialog>; the parent controls `open`. Resets each time it opens. */
export function CorrectStation({ caseId, open, onClose }: { caseId: string; open: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Feedback['kind']>('wrong_recommendation');
  const [shouldHave, setShouldHave] = useState('');
  const [why, setWhy] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  const key = useRef(crypto.randomUUID());

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setKind('wrong_recommendation'); setShouldHave(''); setWhy(''); setState('idle'); setError(null); key.current = crypto.randomUUID();
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!shouldHave.trim() || state !== 'idle') return;
    setState('sending'); setError(null);
    getClient().sendFeedback(caseId, { kind, shouldHave: shouldHave.trim(), why: why.trim(), targetId: null }, key.current).then(
      () => setState('sent'),
      (err: unknown) => { setState('idle'); setError(err instanceof Error ? err.message : 'Could not send. Try again.'); },
    );
  };

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="correct-station-title" className="m-auto w-[min(620px,92vw)] rounded-[14px] border-0 bg-[var(--ark-background)] p-0 text-[var(--ark-text-default)] shadow-2xl backdrop:bg-black/40">
      <div className="flex items-center justify-between border-b border-[var(--ark-divider)] px-4 py-3">
        <b id="correct-station-title" className="ark-t-display-16">Correct Station</b>
        <button type="button" aria-label="Close" onClick={onClose} className="ark-focusable px-2">✕</button>
      </div>
      {state === 'sent' ? (
        <div className="flex flex-col items-start gap-3 p-4">
          <p role="status" className="ark-t-display-16">Thanks, recorded</p>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3 p-4">
          <label className={LABEL}>What was wrong?
            <select className={FIELD} value={kind} onChange={e => setKind(e.target.value as Feedback['kind'])}>
              {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className={LABEL}>What should Station have done?
            <textarea className={FIELD} rows={2} required value={shouldHave} onChange={e => setShouldHave(e.target.value)} />
          </label>
          <label className={LABEL}>Why?
            <span className="ark-t-display-12">helps similar future cases, never changes permissions</span>
            <textarea className={FIELD} rows={2} value={why} onChange={e => setWhy(e.target.value)} />
          </label>
          {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!shouldHave.trim() || state === 'sending'}>Send correction</Button>
          </div>
        </form>
      )}
    </dialog>
  );
}
