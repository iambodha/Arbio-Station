import type { CaseCategory } from '@arbio-station/voice-protocol';
import { Phone } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { clients } from '../clients';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '@arbio-station/ui';

const SITUATIONS: [id: string, category: CaseCategory, steps: number][] = [
  ['gas', 'safety', 3], ['flooding', 'water-leak', 3], ['fire', 'safety', 3], ['locked', 'access', 2], ['medical', 'safety', 2],
];

/** Safety first: what to do, Call 112, then tell Arbio (case created as emergency). Reached from SOS, the sidebar and the report flow. */
export default function Emergency() {
  const t = useT();
  const navigate = useNavigate();
  const { reservationId } = useStay();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const tell = () => {
    if (busy) return;
    setBusy(true); setError(false);
    const s = SITUATIONS.find(([id]) => id === open);
    clients.tickets.createCase({
      reservationId, urgency: 'emergency', photos: [], selfFixTried: [],
      category: s?.[1] ?? 'safety', description: t('report.emergency.case', { what: s ? t(`report.emergency.${s[0]}`) : t('report.emergency.unknown') }),
    }).then(c => navigate(`/s/${reservationId}/issues/${c.id}`), () => { setError(true); setBusy(false); });
  };

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40 text-red">{t('report.emergency.title')}</h1>
      <p className="ark-t-display-16 mt-3">{t('report.emergency.intro')}</p>
      <a href="tel:112" className="ark-btn ark-btn-pill ark-btn-lg ark-btn-full ark-focusable mt-6 gap-2 bg-red text-[var(--ark-dark-100)]">
        <Phone aria-hidden size={18} />{t('report.emergency.call')}
      </a>

      <ul className="mt-8 flex flex-col">
        {SITUATIONS.map(([id, , n]) => (
          <li key={id} className="border-b border-[var(--ark-divider)] last:border-b-0">
            <details open={open === id} onToggle={e => { if (e.currentTarget.open) setOpen(id); else if (open === id) setOpen(null); }}>
              <summary className="ark-focusable ark-t-display-18 cursor-pointer rounded-sm py-4">{t(`report.emergency.${id}`)}</summary>
              <ol className="ark-t-display-16 flex list-decimal flex-col gap-2 pb-5 pl-6">
                {Array.from({ length: n }, (_, i) => <li key={i}>{t(`report.emergency.${id}.${i + 1}`)}</li>)}
              </ol>
            </details>
          </li>
        ))}
      </ul>

      <p className="ark-t-display-14 mt-8 text-[var(--ark-text-subtle)]">{t('report.emergency.tellHelp')}</p>
      <div className="mt-3"><Button onClick={tell} disabled={busy}>{busy ? t('report.sending') : t('report.emergency.tell')}</Button></div>
      {error && <p role="alert" className="ark-t-display-14 mt-4">{t('report.error')}</p>}
    </div>
  );
}
