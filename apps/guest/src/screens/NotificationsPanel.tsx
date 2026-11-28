import { useT } from '../i18n/i18n';

// Stub: Task 9 replaces it. Rendered inside the bell Sheet; call onClose() after navigating to an entry's link.
export default function NotificationsPanel(_: { onClose(): void }) {
  const t = useT();
  return <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('notifications.title')}</p>;
}
