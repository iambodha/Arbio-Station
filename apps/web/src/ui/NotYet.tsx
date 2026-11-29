import { useT } from '../i18n/i18n';
import { useOptionalStay } from '../StayContext';
import { TextLink } from './TextLink';

export const telHref = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, '')}`;

/**
 * A 501 from the API: this part is not built yet. Say so plainly and offer what works instead
 * (Station, the stay's emergency phone, Emergency). Never pretend something was done.
 */
export function NotYet({ message, nothingSent }: { message?: string; nothingSent?: boolean }) {
  const t = useT();
  const ctx = useOptionalStay();
  const phone = ctx?.stay.support.emergencyPhone ?? null;
  return (
    <section role="status" className="my-6 flex flex-col gap-3 border-l-[1.5px] border-[var(--ark-text-default)] pl-4">
      <p className="ark-t-display-18">{message ?? t('shell.notYet.title')}</p>
      {nothingSent && <p className="ark-t-display-14">{t('shell.notYet.nothingSent')}</p>}
      <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('shell.notYet.instead')}</p>
      <p className="ark-t-display-16 flex flex-wrap gap-x-6 gap-y-2">
        {ctx && <TextLink to={`${ctx.base}/station`}>{t('shell.notYet.station')}</TextLink>}
        {phone && <TextLink href={telHref(phone)}>{t('shell.notYet.call', { phone })}</TextLink>}
        {ctx ? (
          <TextLink to={`${ctx.base}/emergency`} className="text-red">
            {t('shell.emergency')}
          </TextLink>
        ) : (
          <TextLink href="tel:112" className="text-red">
            112
          </TextLink>
        )}
      </p>
    </section>
  );
}
