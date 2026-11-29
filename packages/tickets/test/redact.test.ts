import { describe, expect, it } from 'vitest';
import { packSecretsOf, redactCommand, redactForEvent, redactText } from '../src/core/redact.js';
import { CommandSchema } from '../src/domain/commands.js';
import { bot, lena, makeWorld, must, openAnna, run, system } from './fixtures.js';

const ANNA = 'rsv-3eeb36b503f1';
const ANNA_UNIT = 'unt-a80ad179fd0b';
const ALT_UNIT = 'unt-6afae923ccc8';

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

  it('strips Unicode guest names without ASCII-only word boundaries', () => {
    const cleaned = redactText('Lucía Martín called; Lucía is locked out.', [
      'Lucía Martín',
      'Lucía',
      'Martín',
    ]);
    expect(cleaned).toBe('the guest called; the guest is locked out.');
    expect(cleaned).not.toContain('Lucía');
    expect(cleaned).not.toContain('Martín');
  });

  it('cleans the remaining outside free-text command fields', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const c = await openAnna(world);
    const guest = data.reservation(ANNA)?.guest;
    if (!guest) throw new Error('no guest');
    const sensitive = `${guest.fullName} at +49 151 2345 6789, code 4242`;
    const commands = [
      {
        type: 'RecordOwnerReply',
        caseId: c.id,
        actor: lena,
        consentId: 'ocs_test',
        reply: 'question',
        channel: 'email',
        text: sensitive,
      },
      {
        type: 'ChangePriority',
        caseId: c.id,
        actor: lena,
        priority: 'high',
        reason: sensitive,
        reasons: [sensitive],
      },
      {
        type: 'RaiseWarning',
        caseId: c.id,
        actor: lena,
        code: 'test',
        message: sensitive,
        dueAt: null,
        ref: null,
      },
    ] as const;
    for (const raw of commands) {
      const cleaned = redactCommand(CommandSchema.parse(raw), c, data);
      const stored = JSON.stringify(cleaned);
      expect(stored).not.toContain(guest.fullName);
      expect(stored).not.toContain('2345 6789');
      expect(stored).not.toContain('4242');
      expect(stored).toContain('the guest');
      expect(stored).toContain('[phone]');
      expect(stored).toContain('[code]');
    }
  });

  it('scrubs PII and codes in RecordDecision, OpenSubticket, OpenProactiveCase, ProposeAction.params, proposals, assessments and visit options while keeping structured IDs intact', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const guest = data.reservation(ANNA)?.guest;
    if (!guest) throw new Error('no guest');
    const sensitive = `${guest.fullName} (anna.leak@example.org, +49 151 2345 6789, code 4242, pin 987654#)`;
    const expectScrubbed = (serialized: string) => {
      for (const forbidden of [
        guest.fullName,
        guest.firstName,
        guest.lastName,
        'anna.leak@example.org',
        '2345 6789',
        '4242',
        '987654',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
      expect(serialized).toContain('the guest');
      expect(serialized).toContain('[email]');
      expect(serialized).toContain('[phone]');
      expect(serialized).toContain('[code]');
    };

    const proactive = must(
      await world.service.openProactive({
        detector: 'test_detector',
        dedupeKey: 'dedupe-proactive-redact',
        title: `Lock alert for ${sensitive}`,
        category: 'access',
        priority: 'high',
        scope: 'unit',
        unitIds: [ANNA_UNIT],
        buildingId: 'bld-650cdd7b0c00',
        propertyId: 'prp-0efd576848a5',
        affectedReservations: [
          {
            reservationId: ANNA,
            unitId: ANNA_UNIT,
            relation: 'in_stay',
            language: 'en',
          },
        ],
        owningTeam: 'guest_comm_de_at',
        guestVisibility: 'after_notice',
        isBuildingEmergency: false,
        subtickets: [
          {
            kind: 'replace_lock_battery',
            owningTeam: 'property_management_de',
            description: `Subticket for ${sensitive}`,
          },
        ],
        warnings: [
          {
            code: 'battery_low',
            message: `Warning for ${sensitive}`,
            dueAt: null,
            ref: ANNA_UNIT,
          },
        ],
        notes: [`Detector note: ${sensitive}`],
        waitingReason: null,
        expectedResolutionAt: null,
      }),
    ).case;
    const proactiveHistory = JSON.stringify(await world.service.history(proactive.id));
    expectScrubbed(proactiveHistory);
    expect(proactiveHistory).toContain(ANNA);
    expect(proactiveHistory).toContain(ANNA_UNIT);

    const c = await openAnna(world);
    await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'property_management_de',
        description: `Call technician for ${sensitive}`,
      },
    });
    const proposedAction = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: lena,
      actionType: 'relocate_guest',
      params: {
        reservationId: ANNA,
        toUnitId: ALT_UNIT,
        unitRef: ANNA_UNIT,
        templateKey: 'moveOffer',
        language: 'en',
        note: `Relocate ${sensitive}`,
      },
      reason: `Move reason: ${sensitive}`,
    });
    const actionId = proposedAction.case.actions[0]?.id ?? '';
    expect(proposedAction.case.actions[0]?.params).toMatchObject({
      reservationId: ANNA,
      toUnitId: ALT_UNIT,
      unitRef: ANNA_UNIT,
      templateKey: 'moveOffer',
      language: 'en',
    });

    await run(world, {
      type: 'RecordProposal',
      caseId: c.id,
      actor: bot,
      proposal: {
        id: 'pro-redact-1',
        createdAt: '2026-11-28T09:00:00.000Z',
        plannerId: 'rules@1',
        trigger: { kind: 'guest_case', ref: 'ext-1' },
        ticketId: c.id,
        title: `Proposal for ${sensitive}`,
        summary: `Summary for ${sensitive}`,
        steps: [
          {
            kind: 'propose_action',
            ticketId: c.id,
            actionType: 'relocate_guest',
            amountEur: null,
            params: { reservationId: ANNA, toUnitId: ALT_UNIT, instructions: sensitive },
            reason: `Step reason: ${sensitive}`,
          },
          {
            kind: 'open_subticket',
            ticketId: c.id,
            subticket: {
              kind: 'contact_guest',
              owningTeam: 'guest_comm_de_at',
              description: `Step subticket: ${sensitive}`,
            },
          },
        ],
        alternatives: [
          {
            id: 'alt-1',
            label: `Alternative for ${sensitive}`,
            steps: [
              {
                kind: 'set_owner',
                ticketId: c.id,
                team: 'property_management_de',
                assignee: null,
                reason: `Alt owner reason: ${sensitive}`,
              },
            ],
          },
        ],
        reasons: [{ code: 'guest_request', text: `Reason: ${sensitive}`, sources: [] }],
        sources: [],
        confidence: 0.9,
      },
    });

    await run(world, {
      type: 'RecordDecision',
      caseId: c.id,
      actor: lena,
      decision: {
        id: 'dec-redact-1',
        cardId: `card:${actionId}`,
        ticketId: c.id,
        subject: { kind: 'action', actionId },
        outcome: 'edit',
        optionId: null,
        edits: [
          { path: 'params.toUnitId', from: ANNA_UNIT, to: ALT_UNIT },
          { path: 'steps.0.priority', from: 'high', to: 'urgent' },
          { path: 'steps.0.team', from: 'guest_comm_de_at', to: 'property_management_de' },
          { path: 'params.note', from: `Old: ${sensitive}`, to: `New: ${sensitive}` },
        ],
        reason: `Decision reason: ${sensitive}`,
        actionType: 'relocate_guest',
        correction: 'toUnitId',
        decidedBy: 'lena.hartmann',
        decidedAt: '2026-11-28T09:05:00.000Z',
      },
    });

    await run(world, {
      type: 'RecordExternalReport',
      caseId: c.id,
      actor: system,
      party: { kind: 'technician', name: 'Haustechnik Kowalczyk' },
      outcome: {
        kind: 'visit_options',
        options: [
          {
            at: '2026-11-28T15:00:00.000Z',
            label: `Visit option for ${sensitive}`,
            estimatedCostEur: 180,
          },
        ],
      },
      text: `Report text: ${sensitive}`,
    });

    await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: c.id,
      actor: system,
      assessment: {
        ticketId: c.id,
        priority: 'high',
        previousPriority: 'urgent',
        reasons: [{ code: 'test_reason', text: `Assessment: ${sensitive}`, sources: [] }],
        relocation: {
          unitId: ALT_UNIT,
          name: 'Lindenhof Flat 21',
          tier: 'same_building_same_type',
          from: '2026-11-28T14:00:00.000Z',
          to: '2026-11-30T10:00:00.000Z',
          downgrade: true,
          downgradeNote: `Downgrade note: ${sensitive}`,
        },
        assessedAt: '2026-11-28T09:10:00.000Z',
      },
    });

    const history = await world.service.history(c.id);
    const serialized = JSON.stringify(history);
    expectScrubbed(serialized);
    expect(serialized).toContain(ANNA);
    expect(serialized).toContain(ANNA_UNIT);
    expect(serialized).toContain(ALT_UNIT);

    const decisionEvent = history.find((e) => e.type === 'DecisionRecorded');
    expect(
      decisionEvent?.type === 'DecisionRecorded' && decisionEvent.payload.decision.edits,
    ).toEqual(
      expect.arrayContaining([
        { path: 'params.toUnitId', from: ANNA_UNIT, to: ALT_UNIT },
        { path: 'steps.0.priority', from: 'high', to: 'urgent' },
        { path: 'steps.0.team', from: 'guest_comm_de_at', to: 'property_management_de' },
      ]),
    );
  });
});
