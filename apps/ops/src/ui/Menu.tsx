import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A small popover menu: a trigger button and a panel. Closes on outside click and Esc. */
export function Menu({ label, trigger, triggerClass, align = 'right', children, width = 'min-w-[200px]' }: {
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  align?: 'left' | 'right';
  /** Tailwind width class of the panel. */
  width?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative inline-flex">
      <button ref={btn} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} className={triggerClass} onClick={() => setOpen((o) => !o)}>
        {trigger}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute top-[calc(100%+6px)] z-30 flex ${width} max-w-[90vw] flex-col rounded-[12px] border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] p-1.5 text-[13px] shadow-[0_12px_32px_rgba(0,0,0,.14)] ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export const menuItem =
  'ark-focusable flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-2.5 py-2 text-left text-[13px] hover:bg-[var(--ark-background-tint)] disabled:cursor-not-allowed disabled:opacity-50';
