import { useParams } from 'react-router';
import { useT } from '../i18n/i18n';
import { TextLink } from '@arbio-station/ui';
import { Page } from './Entry';

/** kind 'booking': unknown reservation (/s/rsv-nope). kind 'page': unknown path; inside a stay it links back to Home. */
export default function NotFound({ kind = 'page' }: { kind?: 'booking' | 'page' }) {
  const t = useT();
  const { reservationId } = useParams();
  const inStay = kind === 'page' && !!reservationId;
  const body = (
    <div className="my-auto flex flex-col gap-4">
      <h1 className="ark-t-display-40">{t(kind === 'booking' ? 'shell.notFound.bookingTitle' : 'shell.notFound.title')}</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t(kind === 'booking' ? 'shell.notFound.bookingBody' : 'shell.notFound.body')}</p>
      <p className="ark-t-display-16 mt-4">
        {inStay
          ? <TextLink to={`/s/${reservationId}`}>{t('shell.nav.home')}</TextLink>
          : <TextLink to="/">{t('shell.notFound.back')}</TextLink>}
      </p>
    </div>
  );
  return inStay ? body : <Page>{body}</Page>;
}
