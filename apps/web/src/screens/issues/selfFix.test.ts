import { describe, expect, it } from 'vitest';
import { toGuestView } from '../../test/legacy/toGuestView';
import { selfFixSteps } from './selfFix';

const anna = toGuestView('rsv-3eeb36b503f1')!;
const texts = (s: { text: string }[]) => s.map(x => x.text).join('\n');

describe('selfFixSteps', () => {
  it('points Anna to her router for internet', () => {
    expect(texts(selfFixSteps('internet-tv', anna))).toContain('Gallery, on the floor next to the stairs');
  });

  it('points Anna to her fuse box for electricity', () => {
    expect(texts(selfFixSteps('electricity', anna))).toContain('Fuse box next to the entrance');
  });

  it('has no router step when the unit has no Wi-Fi data', () => {
    const steps = selfFixSteps('internet-tv', { ...anna, wifi: null });
    expect(steps.some(s => s.id === 'router')).toBe(false);
    expect(texts(steps)).not.toContain('Gallery');
  });

  it('heating: boiler reset plus the electric heater location', () => {
    const steps = selfFixSteps('heating-hot-water', anna);
    expect(steps.some(s => s.id === 'boiler-reset')).toBe(true);
    expect(texts(steps)).toContain('Cupboard in the hallway');
  });

  it('heating without an electric heater does not mention one', () => {
    const steps = selfFixSteps('heating-hot-water', { ...anna, amenities: [] });
    expect(steps.some(s => s.id === 'heater')).toBe(false);
  });

  it('categories without self-fix steps return none', () => {
    expect(selfFixSteps('noise-neighbours', anna)).toEqual([]);
  });
});
