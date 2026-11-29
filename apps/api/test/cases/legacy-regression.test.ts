import { loadArbioDataSource, SequentialIdGenerator, SimulatedClock } from '@arbio-station/tickets';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../../src/db/client.js';
import { createLogger, memorySink } from '../../src/logging/logger.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { Station } from '../../src/station/station.js';
import { createDomainEventStore } from '../../src/store/postgres-event-store.js';
import { createEventBus } from '../../src/stream/bus.js';

let database: Database;
let station: Station;
beforeAll(async () => {
  database = await createTestDatabase();
  station = await Station.open({
    db: database.db,
    pack: await loadArbioDataSource(DEFAULT_DATA_DIR),
    clock: new SimulatedClock('2026-11-28T09:00:00.000Z'),
    ids: new SequentialIdGenerator(),
    bus: createEventBus(),
    logger: createLogger({ sink: memorySink().sink }),
  });
});
afterAll(async () => {
  await database?.close();
});

it('S1 probe: dishwasher and oven stay separate; unnamed wifi confirmation cannot confirm the oven or gas case', async () => {
  const report = (extractionId: string, title: string, category: 'equipment' | 'internet') =>
    station.intakeGuestCase({
      schemaVersion: 1,
      extractionId,
      conversationId: 'S1-shared-conversation',
      reservationId: 'rsv-3eeb36b503f1',
      reportedAt: '2026-11-28T09:00:00.000Z',
      language: 'en',
      category,
      title,
      summary: title,
      suggestedPriority: 'high',
      confidence: 0.9,
    });
  const dishwasher = await report('S1-dishwasher', 'Dishwasher does not drain', 'equipment');
  const oven = await report('S1-oven', 'Oven still cold, smells of gas', 'equipment');
  const wifi = await report('S1-wifi', 'WiFi down', 'internet');
  if (!dishwasher.ok || !oven.ok || !wifi.ok) throw new Error('Failed to create probe problems');
  expect(oven.value.ticketId).not.toBe(dishwasher.value.ticketId);
  const before = await station.tickets();
  const result = await station.intakeIntent({
    schemaVersion: 1,
    intentId: 'S1-wifi-back',
    kind: 'guest_reports_fixed',
    channel: 'voice',
    botId: 'probe',
    reservationId: 'rsv-3eeb36b503f1',
    occurredAt: '2026-11-28T09:00:00.000Z',
    details: { text: 'wifi is back' },
    confidence: 0.99,
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TICKET' } });
  expect(await station.tickets()).toEqual(before);
  expect(new Set(before.map((c) => c.problemId)).size).toBe(before.length);
  const history = await createDomainEventStore(database.db).readAll({ limit: 1000 });
  expect(
    history.some(
      ({ event }) =>
        event.type === 'ActionExecuted' ||
        event.type === 'ActionExecutionConfirmed' ||
        event.type === 'FixConfirmed',
    ),
  ).toBe(false);
});

it('voice re-extraction updates the same heater on an urgency bump, without merging a second problem', async () => {
  const report = (sequence: number, key: string, suggestedPriority: 'medium' | 'urgent') =>
    station.intakeGuestCase({
      schemaVersion: 1,
      extractionId: `bipo-ext-voice-call-${sequence}-${key}`,
      conversationId: 'voice-call',
      reservationId: 'rsv-3eeb36b503f1',
      reportedAt: '2026-11-28T09:00:00.000Z',
      language: 'en',
      category: 'heating_hot_water',
      title: 'Heater broken',
      summary: 'Heater broken',
      suggestedPriority,
      confidence: 0.99,
    });
  const first = await report(1, 'heater', 'medium');
  const bumped = await report(2, 'heater', 'urgent');
  const different = await report(3, 'second-heater', 'medium');
  if (!first.ok || !bumped.ok || !different.ok) throw new Error('Intake failed');
  expect(bumped.value.ticketId).toBe(first.value.ticketId);
  expect(different.value.ticketId).not.toBe(first.value.ticketId);
  expect((await station.tickets()).find((t) => t.id === first.value.ticketId)?.priority).toBe(
    'urgent',
  );
});
