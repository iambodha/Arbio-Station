import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useUiStrings } from '../strings';

/** Slide-over panel on the right (full width on phones). Native <dialog>: focus trap, Esc and backdrop click close it. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose(): void; title: string; children: ReactNode }) {
  const s = useUiStrings();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref} aria-label={title} onClose={() => { if (open) onClose(); }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-[420px] border-0 border-l border-[var(--ark-divider)] bg-[var(--ark-background)] p-0 text-[var(--ark-text-default)] backdrop:bg-[color-mix(in_srgb,var(--ark-dark-100)_35%,transparent)]"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-4 px-6 pt-6 pb-4">
          <h2 className="ark-t-display-24">{title}</h2>
          <button type="button" onClick={onClose} aria-label={s.close} className="ark-focusable -mr-2 rounded-full p-2">
            <X size={20} strokeWidth={1.5} aria-hidden />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-6 pb-8">{open && children}</div>
      </div>
    </dialog>
  );
}
