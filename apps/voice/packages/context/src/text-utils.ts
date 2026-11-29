import { createHash } from 'node:crypto';
/** Longest excerpt a source may carry into a tool result. */
export const MAX_EXCERPT_CHARS = 360;

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/ß/g, 'ss')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function tokenize(value: string, maxTokens = 80): string[] {
  const normalized = normalizeForSearch(value);
  if (normalized.length === 0) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of normalized.split(' ')) {
    if (token.length < 2 || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
    if (tokens.length >= maxTokens) break;
  }
  return tokens;
}

export function collapseWhitespace(value: string): string {
  return value.replace(/[\t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function boundedExcerpt(value: string, maxChars = MAX_EXCERPT_CHARS): string {
  const collapsed = collapseWhitespace(value).replace(/\n/g, ' · ');
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function countLettersAndDigits(value: string): number {
  const matches = value.match(/[\p{L}\p{N}]/gu);
  return matches?.length ?? 0;
}

export function hasControlCharacters(value: string): boolean {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
}

export function stableShortId(parts: readonly string[], prefix: string): string {
  const digest = sha256Hex(parts.join('\u001f')).slice(0, 16);
  return `${prefix}-${digest}`;
}
