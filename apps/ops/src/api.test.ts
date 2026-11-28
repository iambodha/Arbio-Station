import { describe, expect, it } from 'vitest';
import { berlinLocalToIso, isLead } from './api';

describe('helpers', () => {
  it('lead role and Berlin times', () => {
    expect(isLead(['lead'])).toBe(true);
    expect(isLead(undefined)).toBe(false);
    expect(new Date(berlinLocalToIso('2026-11-28T23:40')).toISOString()).toBe('2026-11-28T22:40:00.000Z');
  });
});
