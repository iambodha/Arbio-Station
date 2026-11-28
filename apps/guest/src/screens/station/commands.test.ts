import { describe, expect, it } from 'vitest';
import { parseLocaleCommand } from './commands';

describe('parseLocaleCommand', () => {
  it.each([
    ['Station, switch to Italian', 'it'],
    ['auf Deutsch bitte', 'de'],
    ['passe en français', 'fr'],
    ['switch to English', 'en'],
    ['the heating is broken', null],
    ['parla italiano per favore', 'it'],
    ['the French window is stuck', null],
    ['Is the manual in English?', null],
  ])('%s → %s', (text, locale) => expect(parseLocaleCommand(text)).toBe(locale));
});
