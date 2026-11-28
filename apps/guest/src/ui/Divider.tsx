/** 1px --ark-divider line; the only separator the design uses. */
export function Divider({ className = '' }: { className?: string }) {
  return <hr className={`m-0 h-0 border-0 border-t border-[var(--ark-divider)] ${className}`} />;
}
