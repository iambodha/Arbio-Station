import { Link } from 'react-router';
import { Bell } from 'lucide-react';
import { useT } from '../i18n/i18n';

/** Mobile (< 640 px): wordmark, red SOS → Emergency, bell. */
export function TopBar({ unread, onBell }: { unread: number; onBell(): void }) {
  const t = useT();
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center justify-between bg-[var(--ark-background)] px-5 sm:hidden">
      <Link to="." className="ark-focusable ark-t-display-20 rounded-sm">{t('shell.brand')}</Link>
      <div className="flex items-center gap-2">
        <Link to="emergency" aria-label={t('shell.emergency')} className="ark-focusable ark-t-mono-12uc rounded-full bg-red px-3.5 py-2 text-[var(--ark-light-100)]">
          {t('shell.sos')}
        </Link>
        <button
          type="button" onClick={onBell} className="ark-focusable relative grid size-10 place-items-center rounded-full"
          aria-label={unread > 0 ? `${t('shell.bell')}, ${t('shell.bellUnread', { count: unread })}` : t('shell.bell')}
        >
          <Bell size={20} strokeWidth={1.5} aria-hidden />
          {unread > 0 && (
            <span aria-hidden className="ark-t-mono-11uc absolute top-1 right-0.5 grid min-w-4 place-items-center rounded-full bg-[var(--ark-background-inverse)] px-1 py-0.5 text-[10px] text-[var(--ark-text-inverse)]">
              {unread}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
