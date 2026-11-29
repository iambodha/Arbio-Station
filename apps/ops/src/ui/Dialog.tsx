import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n/i18n';

/**
 * Modal dialog on the native <dialog>: focus trap, Esc and backdrop click close it, and focus
 * returns to the opener. Render it only while open.
 */
export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current;
    const opener = document.activeElement as HTMLElement | null;
    if (d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal();
      else d.setAttribute('open', '');
    }
    return () => opener?.focus?.();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close.current();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close.current();
      }}
      className={`m-auto ${wide ? 'w-[min(820px,94vw)]' : 'w-[min(560px,94vw)]'} max-h-[90dvh] rounded-[14px] border-0 bg-[var(--ark-background)] p-0 text-[var(--ark-text-default)] shadow-[0_20px_60px_rgba(0,0,0,.3)] backdrop:bg-black/35`}
    >
      <div className="sticky top-0 z-[1] flex items-center justify-between border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-[18px] py-3">
        <h2 className="ark-t-display-14 m-0 font-medium">{title}</h2>
        <button type="button" aria-label={t('common.close')} onClick={() => close.current()} className="ark-focusable cursor-pointer rounded p-1">
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className="px-[18px] py-4">{children}</div>
    </dialog>
  );
}
