import { describe, expect, it } from 'vitest';
import { sessionLanguageOptions, vonageConfigured } from './SessionCreationForm';

describe('session creation options', () => {
  it('offers the full EN/DE/FR guest/support language set', () => {
    expect(sessionLanguageOptions.map((option) => option.value)).toEqual(['en', 'de', 'fr']);
  });

  it('enables Vonage only from explicit configured static health, never mere presence or failure', () => {
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: true, state: 'ready' }])).toBe(true);
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: false, state: 'unconfigured' }])).toBe(false);
    expect(vonageConfigured([{ id: 'vonage-room', label: 'Vonage', configured: false, state: 'failed' }])).toBe(false);
    expect(vonageConfigured([{ id: 'other', label: 'Other', configured: true, state: 'ready' }])).toBe(false);
  });
});
