export type DotTone = 'ink' | 'amber' | 'red' | 'lime' | 'ring';

const TONE: Record<DotTone, string> = {
  ink: 'bg-[var(--ark-text-default)]',
  amber: 'bg-amber',
  red: 'bg-red',
  lime: 'bg-lime',
  ring: 'bg-[var(--ark-background)] border-[1.5px] border-[var(--ark-divider-strong)]',
};
const HALO: Partial<Record<DotTone, string>> = {
  amber: 'shadow-[0_0_0_4px_color-mix(in_srgb,var(--ark-amber)_22%,transparent)]',
  red: 'shadow-[0_0_0_4px_color-mix(in_srgb,var(--ark-red)_22%,transparent)]',
};

/** Colour carries meaning only: ink = done/current page, amber = in progress, red = safety, lime = your turn, ring = not yet. */
export function StatusDot({ tone, halo, size = 7, label, className = '' }: { tone: DotTone; halo?: boolean; size?: number; label?: string; className?: string }) {
  return (
    <span
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      className={`inline-block shrink-0 rounded-full ${TONE[tone]} ${halo ? HALO[tone] ?? '' : ''} ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
