import { useState } from 'react';
import type { GuestContext, TicketDetail } from '@arbio-station/api-client';
import { GuestLinkManager } from '../guest-links/GuestLinks';
import { dateOnly } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { btn, h2 } from '../ui/chips';

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-[var(--ark-text-subtle)]">{k}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

function Guest({ g }: { g: GuestContext }) {
  const t = useT();
  const loc = useLocale();
  const [links, setLinks] = useState(false);
  return (
    <article className="border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5" aria-label={g.guestName}>
      <h3 className="m-0 text-[15px] font-medium">{g.guestName}</h3>
      <dl className="m-0 mt-2 grid grid-cols-[96px_1fr] gap-x-2.5 gap-y-1 text-[13px]">
        <Row k={t('guest.booking')}><span className="font-mono text-[12px]">{g.bookingRef ?? g.reservationId}</span></Row>
        <Row k={t('guest.unit')}>{g.unitName}</Row>
        <Row k={t('guest.stay')}>{dateOnly(g.checkIn, loc)} – {dateOnly(g.checkOut, loc)}</Row>
        <Row k={t('guest.language')}><span className="font-mono uppercase">{g.language}</span></Row>
        {g.email && <Row k={t('guest.email')}><a className="ark-focusable underline underline-offset-4" href={`mailto:${g.email}`}>{g.email}</a></Row>}
        {g.phone && <Row k={t('guest.phone')}><a className="ark-focusable underline underline-offset-4" href={`tel:${g.phone}`}>{g.phone}</a></Row>}
      </dl>
      <p className="m-0 mt-1.5 text-[11px] text-[var(--ark-text-subtle)]">{t('guest.contactPrivate')}</p>
      <div className="mt-3">
        <button type="button" className={btn} aria-expanded={links} onClick={() => setLinks((v) => !v)}>
          {links ? t('guest.hideLinks') : t('guest.links')}
        </button>
        {links && <div className="mt-3"><GuestLinkManager reservationId={g.reservationId} /></div>}
      </div>
    </article>
  );
}

/** Right panel: who the guest is, their stay, and their guest links. Contact details are staff-only. */
export function GuestPanel({ detail }: { detail: TicketDetail }) {
  const t = useT();
  return (
    <aside aria-label={t('guest.label')} className="pb-8">
      <div className="sticky top-0 z-[1] border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-3.5 py-2.5">
        <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--ark-text-subtle)]">{t('guest.title', { n: detail.guests.length })}</span>
      </div>
      {detail.guests.length === 0 ? (
        <div className="px-[18px] py-3.5">
          <h3 className={h2}>{t('guest.none')}</h3>
          <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('guest.noneBody')}</p>
        </div>
      ) : (
        detail.guests.map((g) => <Guest key={g.reservationId} g={g} />)
      )}
    </aside>
  );
}
