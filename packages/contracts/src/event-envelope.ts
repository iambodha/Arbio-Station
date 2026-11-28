import { z } from 'zod';

type Resource<T extends string> = T extends `${infer R}.${string}` ? R : string;
type Action<T extends string> = T extends `${string}.${infer A}` ? A : string;

/** Arbio resource/action vocabulary derived from the existing dotted event type. */
export const eventMetadata = <T extends string>(type: T) => {
  const dot = type.indexOf('.');
  if (dot < 1 || dot === type.length - 1) throw new Error('Expected resource.action event type');
  return {
    resource: type.slice(0, dot) as Resource<T>,
    action: type.slice(dot + 1) as Action<T>,
  };
};

/** Producer helper. For SSE, id/eventId are the frame cursor, not the nested domain event id. */
export const eventEnvelope = <T extends string>(id: string, type: T) => ({
  id,
  eventId: id,
  type,
  ...eventMetadata(type),
});

/** Shared literal fields keep the generated spec and each event variant aligned. */
export const eventEnvelopeFields = <T extends string, I extends z.ZodType>(type: T, id: I) => {
  const { resource, action } = eventMetadata(type);
  return {
    id,
    eventId: id,
    type: z.literal(type),
    resource: z.literal(resource),
    action: z.literal(action),
  };
};

export const hasMatchingEventId = (event: { id: string; eventId: string }): boolean =>
  event.eventId === event.id;

export const hasMatchingEventMetadata = (event: {
  type: string;
  resource: string;
  action: string;
}): boolean => {
  const expected = eventMetadata(event.type);
  return event.resource === expected.resource && event.action === expected.action;
};
