import { useEffect, useRef } from 'react';

/** True while the operator types, or a dialog is open: single-key shortcuts must stay quiet. */
export function typingOrModal(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  if (el?.closest?.('input,textarea,select,[contenteditable="true"]')) return true;
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return true;
  return false;
}

/** Document-level single-key shortcuts. Handlers return false to let the key through. */
export function useHotkeys(map: Record<string, (e: KeyboardEvent) => boolean | void>, enabled = true): void {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (typingOrModal(e)) return;
      const fn = ref.current[e.key];
      if (!fn) return;
      if (fn(e) !== false) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}
