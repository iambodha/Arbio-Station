import { useT } from '../i18n/i18n';

// Stub: replaced by its screen task.
export default function ReportProblem() {
  const t = useT();
  return <h1 className="ark-t-display-40">{t('report.title')}</h1>;
}
