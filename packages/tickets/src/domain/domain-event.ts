import { z } from 'zod';
import { type CaseEvent, CaseEventSchema } from './events.js';
import { type LearningEvent, LearningEventSchema } from './learning.js';
import { type StationEvent, StationEventSchema } from './station.js';

/** Every event the system stores: ticket streams, the policy stream and the station stream. */
export const DomainEventSchema = z.union([
  CaseEventSchema,
  LearningEventSchema,
  StationEventSchema,
]);
export type DomainEvent = CaseEvent | LearningEvent | StationEvent;

/** The stream an event belongs to (events table stream_id). */
export const streamIdOf = (e: DomainEvent): string => ('caseId' in e ? e.caseId : e.streamId);
