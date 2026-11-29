/** Station's avatar: a small lime dot with an "S", used wherever Station speaks or acted. */
export function StationMark({ size = 18, pulse = false }: { size?: number; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      className={`relative inline-grid shrink-0 place-items-center rounded-full bg-[var(--ark-brand)] font-mono font-medium leading-none text-[var(--ark-dark-100)] ${pulse ? "after:absolute after:inset-0 after:rounded-full after:bg-[var(--ark-brand)] after:opacity-60 after:content-[''] motion-safe:after:animate-ping" : ''}`}
    >
      <span className="relative">S</span>
    </span>
  );
}
