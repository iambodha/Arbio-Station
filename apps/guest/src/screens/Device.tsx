import { useT } from '../i18n/i18n';

// Stub: replaced by its screen task.
export default function Device() {
  const t = useT();
  return <h1 className="ark-t-display-40">{t('device.title')}</h1>;
}
