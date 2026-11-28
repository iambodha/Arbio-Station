const EVENT = 'staff:focus-evidence';

export function focusEvidence(id: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: id }));
}

export function onFocusEvidence(cb: (id: string) => void): () => void {
  const h = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}
