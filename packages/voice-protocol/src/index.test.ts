import { describe, expect, it } from 'vitest';
import { clientCommandSchema, createSessionSchema, languageSchema, operatorGrantRequestSchema } from './index.js';

describe('voice session protocol', () => {
  it('accepts Italian everywhere a language is used', () => {
    expect(languageSchema.parse('it')).toBe('it');
    expect(clientCommandSchema.parse({ type: 'text', text: 'ciao', language: 'it' })).toMatchObject({ language: 'it' });
    expect(languageSchema.safeParse('es').success).toBe(false);
  });

  it('requires a guest token to create a session and never takes the reservation from the body', () => {
    expect(createSessionSchema.safeParse({ language: 'en' }).success).toBe(false);
    expect(createSessionSchema.parse({ guestToken: 'a'.repeat(20) })).toMatchObject({ language: 'en', humanLanguage: 'de', transport: 'local' });
    expect(createSessionSchema.safeParse({ guestToken: 'a'.repeat(20), reservationId: 'rsv-0123456789ab' }).success).toBe(false);
  });

  it('carries the staff join grant and the guest\'s answer to a ticket proposal', () => {
    expect(operatorGrantRequestSchema.safeParse({ grant: 'x.y.z' }).success).toBe(false);
    expect(operatorGrantRequestSchema.parse({ grant: 'header.payload.signature-long-enough' }).grant).toContain('header');
    expect(clientCommandSchema.parse({ type: 'ticket_proposal_answer', proposalId: 'prp_1', confirm: true })).toEqual({ type: 'ticket_proposal_answer', proposalId: 'prp_1', confirm: true });
    expect(clientCommandSchema.safeParse({ type: 'ticket_proposal_answer', proposalId: 'prp_1' }).success).toBe(false);
  });
});
