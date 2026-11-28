import { useUiStrings } from '../strings';
import { TextLink } from './TextLink';

export function ErrorState({ message, onRetry }: { message?: string; onRetry?(): void }) {
  const s = useUiStrings();
  return (
    <div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="ark-t-display-18">{message ?? s.errorTitle}</p>
      {onRetry && <TextLink className="ark-t-display-14" onClick={onRetry}>{s.retry}</TextLink>}
    </div>
  );
}
