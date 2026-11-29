import type { Category } from '@arbio-station/tickets';
import { Button } from '@arbio-station/ui';
import { Phone } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { guestApi, newIntentId } from '../api/guest';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';

/** What to do first in each situation (fixed safety advice, the same for every stay). */
const SITUATIONS: [id: string, category: Category, steps: number][] = [
  ['gas', 'safety', 3],
  ['fire', 'safety', 3],
  ['flooding', 'water', 3],
  ['medical', 'safety', 2],
  ['locked', 'access', 2],
];

const tel = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** Safety first: call 112, then Arbio's own lines (from the stay), then tell Arbio in the app. */
export default function Emergency() {
  const t = useT();
  const navigate = useNavigate();
  const { stay, reservationId, tickets } = useStay();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [intentId] = useState(newIntentId);
  const contacts = stay.contacts.filter((c) => c.phone.replace(/\D/g, '') !== '112');

  const tell = () => {
    if (busy) return;
    setBusy(true);
    setError(false);
    const s = SITUATIONS.find(([id]) => id === open);
    guestApi()
      .report({
        intentId,
        category: s?.[1] ?? 'safety',
        description: t('report.emergency.case', { what: s ? t(`report.emergency.${s[0]}`) : t('report.emergency.unknown') }),
      })
      .then(
        (r) => {
          void tickets.refresh();
          navigate(`/s/${reservationId}/issues/${encodeURIComponent(r.ticketId)}`);
        },
        () => {
          setError(true);
          setBusy(false);
        },
      );
  };

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40 text-red">{t('report.emergency.title')}</h1>
      <p className="ark-t-display-16 mt-3">{t('report.emergency.intro')}</p>
      <a href="tel:112" className="ark-btn ark-btn-pill ark-btn-lg ark-btn-full ark-focusable mt-6 gap-2 bg-red text-[var(--ark-dark-100)]">
        <Phone aria-hidden size={18} />
        {t('report.emergency.call')}
      </a>

      {contacts.length > 0 && (
        <section className="mt-8 flex flex-col gap-2" aria-labelledby="arbio-lines">
          <h2 id="arbio-lines" className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">
            {t('report.emergency.arbio')}
          </h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {contacts.map((c) => (
              <li key={c.phone} className="border-b border-[var(--ark-divider)] last:border-b-0">
                <a href={tel(c.phone)} className="ark-focusable ark-t-display-16 flex items-center justify-between gap-4 rounded-sm py-3">
                  <span>{c.label}</span>
                  <span className="font-mono">{c.phone}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ul className="mt-8 flex flex-col">
        {SITUATIONS.map(([id, , n]) => (
          <li key={id} className="border-b border-[var(--ark-divider)] last:border-b-0">
            <details
              open={open === id}
              onToggle={(e) => {
                if (e.currentTarget.open) setOpen(id);
                else if (open === id) setOpen(null);
              }}
            >
              <summary className="ark-focusable ark-t-display-18 cursor-pointer rounded-sm py-4">{t(`report.emergency.${id}`)}</summary>
              <ol className="ark-t-display-16 flex list-decimal flex-col gap-2 pb-5 pl-6">
                {Array.from({ length: n }, (_, i) => (
                  <li key={i}>{t(`report.emergency.${id}.${i + 1}`)}</li>
                ))}
              </ol>
            </details>
          </li>
        ))}
      </ul>

      <p className="ark-t-display-14 mt-8 text-[var(--ark-text-subtle)]">{t('report.emergency.tellHelp')}</p>
      <div className="mt-3">
        <Button onClick={tell} disabled={busy}>
          {busy ? t('report.sending') : t('report.emergency.tell')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="ark-t-display-14 mt-4">
          {t('report.error')}
        </p>
      )}
    </div>
  );
}
