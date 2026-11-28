import { Link } from 'react-router';
import { useT } from '../i18n/i18n';
import { NAV, useActiveTab } from './Sidebar';
import { StatusDot } from './StatusDot';

/** Mobile (< 640 px): five text tabs, lime pill on the active one. */
export function BottomTabs({ issuesOpen }: { issuesOpen: boolean }) {
  const t = useT();
  const active = useActiveTab();
  return (
    <nav aria-label={t('shell.nav.label')} className="fixed inset-x-0 bottom-0 z-10 border-t border-[var(--ark-divider)] bg-[var(--ark-background)] pb-[env(safe-area-inset-bottom)] sm:hidden">
      <ul className="m-0 flex h-[60px] list-none items-center justify-around p-0 px-1">
        {NAV.map(n => (
          <li key={n.tab}>
            <Link
              to={n.to} aria-current={active === n.tab ? 'page' : undefined}
              className={`ark-focusable ark-t-display-14 inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[13px] ${active === n.tab ? 'bg-lime text-[var(--ark-dark-100)]' : 'text-[var(--ark-text-subtle)]'}`}
            >
              {t(`shell.nav.${n.tab}`)}
              {n.tab === 'issues' && issuesOpen && <StatusDot tone="amber" size={6} label={t('shell.nav.issuesOpen')} />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
