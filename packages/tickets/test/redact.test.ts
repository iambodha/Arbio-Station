import { describe, expect, it } from 'vitest';
import { packSecretsOf, redactForEvent } from '../src/core/redact.js';
import { lena, makeWorld, openAnna, run } from './fixtures.js';

const ANNA = 'rsv-3eeb36b503f1';

describe('free text is cleaned before it becomes an event (SECURITY.md, finding: no personal data or codes in events)', () => {
  it('guest case title/summary/symptoms, notes and external reports keep no names, contacts or codes', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const guest = data.reservation(ANNA)?.guest;
    if (!guest) throw new Error('no guest');
    const wifi = packSecretsOf(data).find((s) => /[A-Za-z]/.test(s));
    expect(wifi).toBeDefined(); // the pack has non-numeric secrets (wifi passwords)
    const c = await openAnna(world, {
      title: `${guest.fullName}: heating broken, call +49 151 2345 6789`,
      summary: `Write to anna.test@example.org; the key box code 4242 did not work. Job 31961140 at 15:00.`,
      symptoms: [`${guest.firstName} says the wifi ${wifi} works`],
    });
    await run(world, {
      type: 'AddInternalNote',
      caseId: c.id,
      actor: lena,
      text: `Technician: new door code is 9911#, guest ${guest.lastName} informed.`,
    });
    await run(world, {
      type: 'RecordExternalReport',
      caseId: c.id,
      actor: {
        source: 'external_party',
        party: { kind: 'technician', name: 'Haustechnik Kowalczyk' },
      },
      party: { kind: 'technician', name: 'Haustechnik Kowalczyk' },
      outcome: { kind: 'no_answer' },
      text: `Reached ${guest.fullName} at +49 30 1234567, left the code 7788 in the box.`,
    });
    const stored = JSON.stringify(await world.service.history(c.id));
    for (const secret of [
      guest.fullName,
      guest.firstName,
      guest.lastName,
      'anna.test@example.org',
      '2345 6789',
      '1234567',
      '4242',
      '9911',
      '7788',
      wifi as string,
    ]) {
      expect(stored, 'leaks into events').not.toContain(secret);
    }
    // Useful numbers stay: job ids, times.
    expect(stored).toContain('31961140');
    expect(stored).toContain('15:00');
  });

  it('every secret of the pack is stripped by exact match', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const secrets = packSecretsOf(data);
    expect(secrets.length).toBeGreaterThan(10);
    const text = `codes: ${secrets.join(' | ')}`;
    const cleaned = redactForEvent(text, data, []);
    for (const s of secrets) expect(cleaned).not.toContain(s);
  });
});
