import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { resetDemo } from '../clients';
import { DEMO_PRESETS } from '../clients/mock/seeds';
import { now, setNow } from '../domain/clock';
import { useT } from '../i18n/i18n';
import { Divider } from '@arbio-station/ui';
import { Sheet } from '@arbio-station/ui';
import { StatusDot } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';

const FLAG = 'guest.demo'; // sessionStorage: survives navigation after ?demo=1 is gone
const flagged = () => { try { return sessionStorage.getItem(FLAG) === '1'; } catch { return false; } };

/** Dev guest switcher: visible with ?demo=1 (sticky for the tab) or Ctrl/Cmd+Shift+D. Presets set the demo clock, then load the guest. */
export function DemoSwitcher() {
  const t = useT();
  const { search, pathname } = useLocation();
  const [visible, setVisible] = useState(flagged);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(search).get('demo') !== '1') return;
    try { sessionStorage.setItem(FLAG, '1'); } catch { /* storage blocked */ }
    setVisible(true);
  }, [search]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.key.toLowerCase() !== 'd') return;
      e.preventDefault();
      setVisible(true);
      setOpen(o => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!visible) return null;
  const at = now().getTime();
  // Full reload on purpose: every screen recomputes from the new clock, no stale state mid-demo.
  const pick = (p: (typeof DEMO_PRESETS)[number]) => { setNow(p.now); window.location.assign(`/s/${p.reservationId}`); };

  return (
    <>
      <button
        type="button" onClick={() => setOpen(true)}
        className="ark-focusable ark-t-mono-11uc fixed right-4 bottom-20 z-10 rounded-full bg-[var(--ark-background)] px-2 py-1 text-[var(--ark-text-subtle)] underline decoration-dotted underline-offset-4 hover:text-[var(--ark-text-default)] sm:right-6 sm:bottom-6"
      >
        {t('shell.demo')}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('shell.demo.title')}>
        <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('shell.demo.hint')}</p>
        <ul className="m-0 mt-6 list-none p-0">
          {DEMO_PRESETS.map(p => {
            const current = pathname.startsWith(`/s/${p.reservationId}`) && Date.parse(p.now) === at;
            return (
              <li key={p.label}>
                <button type="button" onClick={() => pick(p)} aria-current={current || undefined} className="ark-focusable flex w-full items-center gap-3 rounded-sm py-3.5 text-left">
                  <span className="ark-t-display-16 flex-1">{p.label}</span>
                  {current && <StatusDot tone="ink" />}
                  <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{p.reservationId}</span>
                </button>
                <Divider />
              </li>
            );
          })}
        </ul>
        <p className="ark-t-display-14 mt-6">
          <TextLink onClick={() => { resetDemo(); window.location.reload(); }}>{t('shell.demo.reset')}</TextLink>
        </p>
      </Sheet>
    </>
  );
}
