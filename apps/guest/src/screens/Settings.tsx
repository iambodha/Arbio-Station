import { useState, type ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { LanguagePicker } from '../ui/Sidebar';
import { setThemePref, useThemePref, type ThemePref } from '@arbio-station/ui';
import { DemoTag } from '../ui/DemoTag';
import { Divider } from '@arbio-station/ui';
import { Button } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';
import { A11Y, isOn, setA11y } from './settings/a11y';

function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange?(v: boolean): void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={`ark-focusable relative h-5 w-9 shrink-0 rounded-full border border-[var(--ark-divider-strong)] disabled:opacity-60 ${checked ? 'bg-[var(--ark-text-default)]' : ''}`}
    >
      <span className={`absolute top-0.5 size-3.5 rounded-full ${checked ? 'left-[18px] bg-[var(--ark-text-inverse)]' : 'left-0.5 bg-[var(--ark-text-default)]'}`} />
    </button>
  );
}

function Row({ label, tag, children }: { label: string; tag?: boolean; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="flex items-baseline gap-3">{label}{tag && <DemoTag />}</span>
      {children}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <Divider />
      <h2 className="ark-t-display-24">{title}</h2>
      {children}
    </section>
  );
}

const field = 'ark-focusable ark-t-display-16 w-full border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-2';

export default function Settings() {
  const t = useT();
  const { reservationId } = useStay();
  const [a11y, setA] = useState(() => Object.fromEntries(A11Y.map((a) => [a.attr, isOn(a.attr)])));
  const [channels, setChannels] = useState({ sms: false, whatsapp: false, email: false });
  const storeKey = `guest.contact.${reservationId}`;
  const [contact, setContact] = useState<{ email: string; phone: string }>(() => {
    try { return { email: '', phone: '', ...JSON.parse(localStorage.getItem(storeKey) ?? '{}') }; } catch { return { email: '', phone: '' }; }
  });
  const [saved, setSaved] = useState<'ok' | 'failed' | null>(null);
  const theme = useThemePref();

  const save = () => {
    try { localStorage.setItem(storeKey, JSON.stringify(contact)); setSaved('ok'); } catch { setSaved('failed'); }
  };

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('settings.title')}</h1>

      <Group title={t('settings.language')}><LanguagePicker /></Group>

      <Group title={t('shell.theme.label')}>
        <div role="radiogroup" aria-label={t('shell.theme.label')} className="flex flex-wrap gap-6">
          {(['light', 'dark', 'system'] as ThemePref[]).map((p) => (
            <label key={p} className="ark-t-display-16 flex cursor-pointer items-center gap-2">
              <input type="radio" name="theme" className="ark-focusable accent-[var(--ark-text-default)]" checked={theme === p} onChange={() => setThemePref(p)} />
              {t(`shell.theme.${p}`)}
            </label>
          ))}
        </div>
      </Group>

      <Group title={t('settings.notifications')}>
        <Row label={t('settings.notif.inapp')}><Switch checked disabled label={t('settings.notif.inapp')} /></Row>
        {(['sms', 'whatsapp', 'email'] as const).map((c) => (
          <Row key={c} label={t(`settings.notif.${c}`)} tag>
            <Switch checked={channels[c]} onChange={(v) => setChannels({ ...channels, [c]: v })} label={t(`settings.notif.${c}`)} />
          </Row>
        ))}
      </Group>

      <Group title={t('settings.contact')}>
        <label className="flex flex-col gap-1">
          <span className="text-[var(--ark-text-subtle)]">{t('settings.contact.email')}</span>
          <input type="email" autoComplete="email" value={contact.email} onChange={(e) => { setSaved(null); setContact({ ...contact, email: e.target.value }); }} className={field} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[var(--ark-text-subtle)]">{t('settings.contact.phone')}</span>
          <input type="tel" autoComplete="tel" value={contact.phone} onChange={(e) => { setSaved(null); setContact({ ...contact, phone: e.target.value }); }} className={field} />
        </label>
        <div className="flex items-center gap-4">
          <Button onClick={save}>{t('settings.contact.save')}</Button>
          {saved === 'ok' && <span role="status" className="text-[var(--ark-text-subtle)]">{t('settings.contact.saved')}</span>}
          {saved === 'failed' && <span role="alert">{t('settings.contact.saveFailed')}</span>}
        </div>
      </Group>

      <Group title={t('settings.a11y')}>
        {A11Y.map((a) => (
          <Row key={a.attr} label={t(a.label)}>
            <Switch checked={!!a11y[a.attr]} label={t(a.label)} onChange={(v) => { setA11y(a.attr, v); setA({ ...a11y, [a.attr]: v }); }} />
          </Row>
        ))}
      </Group>

      <Group title={t('settings.coguests')}>
        <Row label={t('settings.coguests.add')} tag />
      </Group>

      <TextLink to={`/s/${reservationId}/device`}>{t('settings.device')}</TextLink>
    </div>
  );
}
