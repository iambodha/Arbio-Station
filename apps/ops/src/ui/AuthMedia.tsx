import { useEffect, useState } from 'react';
import { reportUnauthorized } from '../api';
import { apiUrl } from '../config';
import { useT } from '../i18n/i18n';

type MediaState = { kind: 'loading' } | { kind: 'ready'; url: string } | { kind: 'error'; status: number };

let fetchImpl: typeof fetch = (i, init) => globalThis.fetch(i, init);
/** Tests replace the fetch used for attachment and recording bytes. */
export const setMediaFetch = (f: typeof fetch): void => {
  fetchImpl = f;
};

/**
 * Attachment and recording bytes need the staff session (`credentials: 'include'`). They are read
 * into a blob URL so it also works when the API is on another origin, and are never cached.
 */
export function useAuthBlobUrl(path: string | null): MediaState {
  const [state, setState] = useState<MediaState>({ kind: 'loading' });
  useEffect(() => {
    if (!path) return;
    let live = true;
    let objectUrl: string | null = null;
    setState({ kind: 'loading' });
    fetchImpl(apiUrl(path), { credentials: 'include', cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) reportUnauthorized();
        if (!res.ok) throw Object.assign(new Error('media'), { status: res.status });
        const blob = await res.blob();
        if (!live) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ kind: 'ready', url: objectUrl });
      })
      .catch((e: unknown) => {
        if (live) setState({ kind: 'error', status: (e as { status?: number }).status ?? 0 });
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  return state;
}

export function AuthImage({ path, alt, className = '' }: { path: string; alt: string; className?: string }) {
  const t = useT();
  const s = useAuthBlobUrl(path);
  if (s.kind === 'loading') return <div role="status" aria-label={t('common.loading')} className={`animate-pulse bg-[var(--ark-background-tint)] motion-reduce:animate-none ${className}`} />;
  if (s.kind === 'error') return <div role="alert" className={`grid place-items-center bg-[var(--ark-background-tint)] p-2 text-center text-[11px] text-[var(--ark-text-subtle)] ${className}`}>{t('media.failed')}</div>;
  return <img src={s.url} alt={alt} className={`object-cover ${className}`} />;
}

export function AuthAudio({ path, label }: { path: string; label: string }) {
  const t = useT();
  const s = useAuthBlobUrl(path);
  if (s.kind === 'loading') return <p role="status" className="text-xs text-[var(--ark-text-subtle)]">{t('media.loadingRecording')}</p>;
  if (s.kind === 'error') return <p role="alert" className="text-xs text-[var(--ark-red)]">{s.status === 404 ? t('media.noRecording') : t('media.failed')}</p>;
  // biome-ignore lint/a11y/useMediaCaption: call recordings have no caption track; the transcript is shown next to it.
  return <audio controls src={s.url} aria-label={label} className="h-9 w-full" />;
}
