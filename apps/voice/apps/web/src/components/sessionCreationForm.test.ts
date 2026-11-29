import { describe, expect, it } from 'vitest';
import { parseUnitIdInput, sessionLanguageOptions, vonageConfigured } from './SessionCreationForm';

describe('session creation options', () => {
  it('offers the full EN/DE/FR guest/support language set', () => {
    expect(sessionLanguageOptions.map((option) => option.value)).toEqual(['en', 'de', 'fr', 'it']);
  });

  it('enables Vonage only from explicit configured static health, never mere presence or failure', () => {
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: true, state: 'ready' }])).toBe(true);
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: false, state: 'unconfigured' }])).toBe(false);
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: false, state: 'failed' }])).toBe(false);
    expect(vonageConfigured([{ id: 'other', label: 'Other', configured: true, state: 'ready' }])).toBe(false);
  });

  it('treats a blank unit id as the server default and trims valid ids', () => {
    expect(parseUnitIdInput('')).toEqual({ ok: true });
    expect(parseUnitIdInput('   ')).toEqual({ ok: true });
    expect(parseUnitIdInput('  unt-a80ad179fd0b ')).toEqual({ ok: true, unitId: 'unt-a80ad179fd0b' });
  });

  it('rejects unit ids that the shared contract schema would refuse', () => {
    expect(parseUnitIdInput('../etc/passwd').ok).toBe(false);
    expect(parseUnitIdInput('unit with spaces').ok).toBe(false);
    expect(parseUnitIdInput('-leading-dash').ok).toBe(false);
    expect(parseUnitIdInput('a'.repeat(81)).ok).toBe(false);
  });
});
