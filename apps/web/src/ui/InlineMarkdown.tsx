import { createElement, Fragment, type ReactNode } from 'react';

export type InlineSegment = { bold: boolean; text: string };

const BOLD_RE = /\*\*([^*]+)\*\*/g;

/**
 * Splits plain text with inline `**bold**` markers into typed segments.
 * Safe by construction: never interprets HTML or URLs.
 */
export function parseInlineBold(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(BOLD_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) out.push({ bold: false, text: text.slice(lastIndex, start) });
    out.push({ bold: true, text: match[1]! });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length || out.length === 0) {
    out.push({ bold: false, text: text.slice(lastIndex) });
  }
  return out;
}

/** XSS-safe inline `**bold**` renderer using React `<strong>` elements (no dangerouslySetInnerHTML). */
export function renderInlineMarkdown(text: string): ReactNode {
  const segments = parseInlineBold(text);
  if (segments.length === 1 && !segments[0]!.bold) return segments[0]!.text;
  return segments.map((seg, i) =>
    seg.bold ? createElement('strong', { key: i }, seg.text) : createElement(Fragment, { key: i }, seg.text),
  );
}
