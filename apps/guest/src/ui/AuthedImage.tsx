import { useEffect, useState } from 'react';
import { fetchAttachment } from '../api/guest';
import { useT } from '../i18n/i18n';

/** An attachment photo. The API needs the guest token, so it is fetched and shown from a blob URL. */
export function AuthedImage({ url, alt, className = '' }: { url: string; alt: string; className?: string }) {
  const t = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    fetchAttachment(url, ctl.signal).then(
      (blob) => {
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      },
      () => {
        if (!ctl.signal.aborted) setFailed(true);
      },
    );
    return () => {
      ctl.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);
  if (failed)
    return (
      <span role="img" aria-label={alt} className={`ark-t-display-14 grid place-items-center bg-[var(--ark-divider)] text-center text-[var(--ark-text-subtle)] ${className}`}>
        {t('shell.photoError')}
      </span>
    );
  if (!src) return <span aria-hidden className={`block animate-pulse bg-[var(--ark-divider)] ${className}`} />;
  return <img src={src} alt={alt} className={`object-cover ${className}`} />;
}
