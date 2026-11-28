import { useT } from '../i18n/i18n';

/** Small grey "Demo" tag for fake data a judge could mistake for real (channels, device readings, payment). */
export function DemoTag() {
  const t = useT();
  return <span className="ark-t-mono-11uc inline-block align-middle text-[var(--ark-text-subtle)]">{t('shell.demo')}</span>;
}
