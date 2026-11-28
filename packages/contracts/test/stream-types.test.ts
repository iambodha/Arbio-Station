import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AgentStreamEvent,
  CONVERSATION_STREAM_EVENT_TYPES,
  type ConversationStreamEvent,
  ConversationStreamEventSchema,
  eventEnvelope,
  type GuestActionNotice,
  type GuestStreamEvent,
} from '../src/index.js';

/**
 * Compile-time contract of the typed SSE unions. These assertions are enforced by
 * `pnpm typecheck` (tsconfig.json includes test/), the runtime parts by vitest.
 */

type ConversationType = ConversationStreamEvent['type'];
type DataOf<T extends ConversationType> = Extract<ConversationStreamEvent, { type: T }>['data'];

const ACTION_TYPES = [
  'action.proposed',
  'action.authorized',
  'action.execution_started',
  'action.execution_confirmed',
  'action.execution_failed',
  'action.execution_unknown',
] as const;

/** Exhaustive consumer: compiles only while every variant narrows to its own payload. */
const summarize = (event: ConversationStreamEvent): string => {
  switch (event.type) {
    case 'turn.accepted':
      return `${event.data.turnId}@${event.data.revision}`;
    case 'response.delta':
      return event.data.delta;
    case 'response.final':
      return event.data.text;
    case 'clarification.required':
      return event.data.question;
    case 'case.linked':
    case 'case.updated':
      return event.data.caseId;
    case 'action.proposed':
    case 'action.authorized':
    case 'action.execution_started':
    case 'action.execution_confirmed':
    case 'action.execution_failed':
    case 'action.execution_unknown':
      return `${event.data.actionId}:${event.data.state}`;
    case 'approval.required':
      return event.data.guestSummary;
    case 'handoff.required':
      return event.data.guestMessage;
    case 'run.started':
    case 'run.completed':
      return event.data.runId;
    case 'run.failed':
      return String(event.data.degraded);
    case 'identity.verified':
    case 'identity.expired':
      return event.type;
    case 'conversation.ended':
      return event.data.reason;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
};

describe('typed stream unions (compile-time)', () => {
  it('ConversationStreamEvent["type"] is the literal union of all frame names', () => {
    expectTypeOf<ConversationType>().toEqualTypeOf<
      (typeof CONVERSATION_STREAM_EVENT_TYPES)[number]
    >();
    expectTypeOf<ConversationType>().not.toEqualTypeOf<string>();
    expectTypeOf<(typeof ACTION_TYPES)[number]>().toExtend<ConversationType>();
    // @ts-expect-error unknown event names are not part of the contract
    const bogus: ConversationType = 'not.a.real.event';
    expect(CONVERSATION_STREAM_EVENT_TYPES).not.toContain(bogus);
    expect(CONVERSATION_STREAM_EVENT_TYPES).toHaveLength(20);
  });

  it('narrowing on type yields that variant’s payload only', () => {
    expectTypeOf<DataOf<'turn.accepted'>>().toHaveProperty('turnId');
    expectTypeOf<DataOf<'turn.accepted'>>().not.toHaveProperty('guestSummary');
    for (const t of ACTION_TYPES) expect(CONVERSATION_STREAM_EVENT_TYPES).toContain(t);
    expectTypeOf<DataOf<'action.execution_confirmed'>>().toEqualTypeOf<GuestActionNotice>();
    expectTypeOf<
      Extract<ConversationStreamEvent, { type: 'action.proposed' }>['resource']
    >().toEqualTypeOf<'action'>();
    expectTypeOf<AgentStreamEvent['type']>().not.toEqualTypeOf<string>();
    expectTypeOf<GuestStreamEvent['type']>().toEqualTypeOf<
      'case.updated' | 'notification.created' | 'access.revoked'
    >();
  });

  it('a parsed frame narrows at runtime too; unknown names fail to parse', () => {
    const accepted = ConversationStreamEventSchema.parse({
      ...eventEnvelope('cnv:1', 'turn.accepted'),
      occurredAt: '2026-11-28T09:00:00.000Z',
      data: {
        conversationId: 'cnv_00000001',
        turnId: 'trn_00000001',
        revision: 1,
        duplicate: false,
        caseIds: [],
        problemIds: [],
      },
    });
    expect(summarize(accepted)).toBe('trn_00000001@1');
    const unknown = ConversationStreamEventSchema.safeParse({
      ...eventEnvelope('cnv:2', 'not.a_real_event'),
      occurredAt: '2026-11-28T09:00:00.000Z',
      data: {},
    });
    expect(unknown.success).toBe(false);
  });
});
