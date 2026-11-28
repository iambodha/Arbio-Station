import { Link } from 'react-router';
import { useT } from '../i18n/i18n';
import { NAV, useActiveTab } from './Sidebar';
import { StatusDot } from '@arbio-station/ui';

/** Mobile (< 640 px): five text tabs, the active one underlined. */
export function BottomTabs({ issuesOpen }: { issuesOpen: boolean }) {
  const t = useT();
  const active = useActiveTab();
  return (
    <nav aria-label={t('shell.nav.label')} className="fixed inset-x-0 bottom-0 z-10 border-t border-[var(--ark-divider)] bg-[var(--ark-background)] pb-[env(safe-area-inset-bottom)] sm:hidden">
      <ul className="m-0 flex h-[60px] list-none items-stretch justify-around p-0 px-1">
        {NAV.map(n => (
          <li key={n.tab} className="flex h-full">
            {/* The whole bar height is the hit area (≥ 44 px); the underline is only the visual. */}
            <Link
              to={n.to} aria-current={active === n.tab ? 'page' : undefined}
              className="ark-focusable flex h-full items-center rounded-sm px-0.5"
            >
              <span className={`inline-flex items-center gap-1 px-2.5 py-1.5 font-display text-[13px] leading-5 ${active === n.tab ? 'text-[var(--ark-text-default)] underline decoration-[1.5px] underline-offset-[6px]' : 'text-[var(--ark-text-subtle)]'}`}>
                {t(`shell.nav.${n.tab}`)}
                {n.tab === 'issues' && issuesOpen && <StatusDot tone="amber" size={6} label={t('shell.nav.issuesOpen')} />}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
