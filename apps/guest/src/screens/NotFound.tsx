import { TextLink } from '@arbio-station/ui';
import { useParams } from 'react-router';
import { useT } from '../i18n/i18n';
import { Page } from './Entry';

/** Unknown path. Inside a stay it links back to Home; outside it links to "/". */
export default function NotFound() {
  const t = useT();
  const { reservationId } = useParams();
  const body = (
    <div className="my-auto flex flex-col gap-4">
      <h1 className="ark-t-display-40">{t('shell.notFound.title')}</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('shell.notFound.body')}</p>
      <p className="ark-t-display-16 mt-4">
        {reservationId ? <TextLink to={`/s/${reservationId}`}>{t('shell.nav.home')}</TextLink> : <TextLink to="/">{t('shell.notFound.back')}</TextLink>}
      </p>
    </div>
  );
  return reservationId ? body : <Page>{body}</Page>;
}
