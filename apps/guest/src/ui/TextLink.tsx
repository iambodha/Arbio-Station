import type { ReactNode } from 'react';
import { Link } from 'react-router';

type Props = {
  children: ReactNode; className?: string; muted?: boolean;
  /** In-app route (relative paths resolve against the current route). */
  to?: string;
  /** External URL, e.g. tel:112 or a booking channel. */
  href?: string;
  onClick?(): void;
  disabled?: boolean;
};

/** Secondary action: plain underlined text. Renders a router Link, an <a>, or a <button>. */
export function TextLink({ children, className = '', muted, to, href, onClick, disabled }: Props) {
  const cls = `ark-focusable underline underline-offset-4 decoration-[var(--ark-divider-strong)] hover:decoration-current rounded-sm disabled:opacity-40 ${muted ? 'text-[var(--ark-text-subtle)]' : ''} ${className}`;
  if (to !== undefined) return <Link to={to} onClick={onClick} className={cls}>{children}</Link>;
  if (href !== undefined) return <a href={href} onClick={onClick} className={cls}>{children}</a>;
  return <button type="button" onClick={onClick} disabled={disabled} className={cls}>{children}</button>;
}
