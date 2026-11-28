import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_STREAM_EVENTS,
  CaseWorkspaceSchema,
  ChangeNoticeFrameSchema,
  CONVERSATION_STREAM_EVENTS,
  DOMAIN_EVENTS,
  DomainEventFrameSchema,
  eventEnvelope,
  eventMetadata,
  GUEST_STREAM_EVENTS,
  pageOf,
} from '../src/index.js';

describe('Arbio list envelopes', () => {
  it('requires pagination metadata on empty, terminal and continuing pages', () => {
    const schema = pageOf(z.string());
    for (const page of [
      { data: [], meta: { nextCursor: null, limit: 50, hasMore: false } },
      { data: ['one'], meta: { nextCursor: null, limit: 1, hasMore: false } },
      { data: ['one'], meta: { nextCursor: 'opaque_2', limit: 1, hasMore: true } },
    ])
      expect(schema.parse(page)).toEqual(page);
    expect(schema.safeParse({ data: [], nextCursor: null }).success).toBe(false);
    for (const limit of [0, 201, 1.5]) {
      expect(
        schema.safeParse({ data: [], meta: { nextCursor: null, limit, hasMore: false } }).success,
      ).toBe(false);
    }
    for (const field of ['nextCursor', 'limit', 'hasMore']) {
      const meta: Record<string, unknown> = { nextCursor: null, limit: 50, hasMore: false };
      delete meta[field];
      expect(schema.safeParse({ data: [], meta }).success).toBe(false);
    }
  });

  it('uses the same envelope for workspace timeline and evidence previews', () => {
    const page = { data: [], meta: { nextCursor: null, limit: 50, hasMore: false } };
    expect(CaseWorkspaceSchema.shape.timeline.parse(page)).toEqual(page);
    expect(CaseWorkspaceSchema.shape.evidence.parse(page)).toEqual(page);
  });
});

describe('Arbio event aliases', () => {
  it('adds correctly derived resource/action literals to every event and typed SSE variant', () => {
    for (const schema of [
      ...DOMAIN_EVENTS,
      ...CONVERSATION_STREAM_EVENTS,
      ...AGENT_STREAM_EVENTS,
      ...GUEST_STREAM_EVENTS,
    ]) {
      const type = schema.shape.type.value;
      const { resource, action } = eventMetadata(type);
      expect(schema.shape.resource.parse(resource), type).toBe(type.split('.')[0]);
      expect(schema.shape.action.parse(action), type).toBe(type.split('.')[1]);
      expect(schema.shape.resource.safeParse('wrong').success, type).toBe(false);
      expect(schema.shape.action.safeParse('wrong').success, type).toBe(false);
      expect(schema.shape.eventId).toBe(schema.shape.id);
    }
  });

  const event = {
    ...eventEnvelope('evt_00000001', 'case.updated'),
    schemaVersion: 1,
    occurredAt: '2026-11-28T09:00:00.000Z',
    tenantId: 'ten_00000001',
    streamId: 'cas_00000001',
    seq: 1,
    actor: { kind: 'system', id: 'worker', displayName: null },
    correlationId: 'req-00000001',
    causationId: null,
    data: { caseId: 'cas_00000001', changed: ['summary'] },
  };

  it('preserves both frame and domain event ids and rejects inconsistent aliases', () => {
    const frame = {
      ...eventEnvelope('case:2', event.type),
      occurredAt: event.occurredAt,
      data: event,
    };
    expect(DomainEventFrameSchema.parse(frame)).toEqual(frame);
    for (const change of [
      { eventId: 'case:3' },
      { resource: 'action' },
      { action: 'opened' },
      { type: 'case.opened' },
    ]) {
      expect(DomainEventFrameSchema.safeParse({ ...frame, ...change }).success).toBe(false);
    }
    expect(
      DomainEventFrameSchema.safeParse({ ...frame, data: { ...event, eventId: 'evt_00000002' } })
        .success,
    ).toBe(false);
  });

  it('derives firehose metadata from the domain type while retaining type change', () => {
    const frame = {
      id: 'all:2',
      eventId: 'all:2',
      type: 'change',
      occurredAt: event.occurredAt,
      ...eventMetadata(event.type),
      data: {
        eventId: event.id,
        eventType: event.type,
        ...eventMetadata(event.type),
        streamId: event.streamId,
        caseId: 'cas_00000001',
        conversationId: null,
        incidentId: null,
      },
    };
    expect(ChangeNoticeFrameSchema.parse(frame)).toEqual(frame);
    expect(ChangeNoticeFrameSchema.safeParse({ ...frame, action: 'opened' }).success).toBe(false);
    expect(
      ChangeNoticeFrameSchema.safeParse({ ...frame, data: { ...frame.data, resource: 'action' } })
        .success,
    ).toBe(false);
  });
});
