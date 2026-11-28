import { z } from 'zod';
import { type CaseEvent, CaseEventSchema } from './events.js';
import { type LearningEvent, LearningEventSchema } from './learning.js';

/** Every event the system stores: ticket streams + the policy stream. FROZEN after step 0. */
export const DomainEventSchema = z.union([CaseEventSchema, LearningEventSchema]);
export type DomainEvent = CaseEvent | LearningEvent;

/** The stream an event belongs to (events table stream_id). */
export const streamIdOf = (e: DomainEvent): string => ('caseId' in e ? e.caseId : e.streamId);
