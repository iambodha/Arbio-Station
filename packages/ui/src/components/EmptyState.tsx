import type { ReactNode } from 'react';

/** Text-only empty state: a quiet line, optional detail and one action (usually a TextLink). */
export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center">
      <p className="ark-t-display-18">{title}</p>
      {body && <p className="ark-t-display-14 max-w-[40ch] text-[var(--ark-text-subtle)]">{body}</p>}
      {action && <div className="ark-t-display-14 mt-3">{action}</div>}
    </div>
  );
}
