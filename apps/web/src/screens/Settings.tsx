import { type ReactNode, useState } from 'react';
import { useT } from '../i18n/i18n';
import { LanguagePicker } from '../ui/Sidebar';
import { Divider } from '../ui/Divider';
import { setThemePref, type ThemePref, useThemePref } from '../ui/theme';
import { A11Y, isOn, setA11y } from './settings/a11y';

function Switch({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`ark-focusable relative h-5 w-9 shrink-0 rounded-full border border-[var(--ark-divider-strong)] ${checked ? 'bg-[var(--ark-text-default)]' : ''}`}
    >
      <span className={`absolute top-0.5 size-3.5 rounded-full ${checked ? 'left-[18px] bg-[var(--ark-text-inverse)]' : 'left-0.5 bg-[var(--ark-text-default)]'}`} />
    </button>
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

/** Language, theme and accessibility. Stored in this browser only (Myron's honest reduction). */
export default function Settings() {
  const t = useT();
  const [a11y, setA] = useState(() => Object.fromEntries(A11Y.map((a) => [a.attr, isOn(a.attr)])));
  const theme = useThemePref();

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('settings.title')}</h1>

      <Group title={t('settings.language')}>
        <LanguagePicker />
      </Group>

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

      <Group title={t('settings.a11y')}>
        {A11Y.map((a) => (
          <div key={a.attr} className="flex items-center justify-between gap-4 py-2">
            <span>{t(a.label)}</span>
            <Switch
              checked={!!a11y[a.attr]}
              label={t(a.label)}
              onChange={(v) => {
                setA11y(a.attr, v);
                setA({ ...a11y, [a.attr]: v });
              }}
            />
          </div>
        ))}
      </Group>
      <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('settings.local')}</p>
    </div>
  );
}
