import { focusEvidence } from '../focus';

export type CitationPart = { kind: 'text'; text: string } | { kind: 'cite'; id: string };

/** `[E1]` becomes a cite only when `E1` is a known evidence id; otherwise it stays literal text. */
export function parseCitations(text: string, known: ReadonlySet<string>): CitationPart[] {
  const parts: CitationPart[] = [];
  const addText = (t: string) => {
    if (!t) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.text += t;
    else parts.push({ kind: 'text', text: t });
  };
  let at = 0;
  for (const m of text.matchAll(/\[([A-Za-z0-9_:-]+)\]/g)) {
    const id = m[1] ?? '';
    addText(text.slice(at, m.index));
    if (known.has(id)) parts.push({ kind: 'cite', id });
    else addText(m[0]);
    at = m.index + m[0].length;
  }
  addText(text.slice(at));
  return parts;
}

export function CitedText({ text, known }: { text: string; known: ReadonlySet<string> }) {
  return (
    <>
      {parseCitations(text, known).map((p, i) =>
        p.kind === 'text' ? <span key={i}>{p.text}</span> : (
          <button
            key={i} type="button" onClick={() => focusEvidence(p.id)} aria-label={`Show evidence ${p.id}`}
            className="mx-px cursor-pointer rounded-[3px] border border-[var(--ark-divider-medium)] bg-[var(--ark-background-tint)] px-[3px] align-[1px] font-mono text-[10px] leading-[1.3] text-inherit hover:bg-[var(--ark-brand)] hover:text-[var(--ark-dark-100)]"
          >{p.id}</button>
        ))}
    </>
  );
}
