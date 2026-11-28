import { useT } from '../i18n/i18n';
import { TextLink } from './TextLink';

export function ErrorState({ message, onRetry }: { message?: string; onRetry?(): void }) {
  const t = useT();
  return (
    <div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="ark-t-display-18">{message ?? t('shell.error.title')}</p>
      {onRetry && <TextLink className="ark-t-display-14" onClick={onRetry}>{t('shell.error.retry')}</TextLink>}
    </div>
  );
}
