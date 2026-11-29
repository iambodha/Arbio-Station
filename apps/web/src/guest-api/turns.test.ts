import { SubmitTurnRequestSchema } from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import { GuestApiError } from './errors';
import { newTurnDraft, outcomeOfError, turnBody } from './turns';

describe('guest conversation turns', () => {
  it('preserves original words, urgency and self-help answers for central triage', () => {
    const draft = newTurnDraft({ text: '  The tap is leaking.  ', report: {
      categoryHint: 'water', urgency: 'urgent', selfHelpTried: ['I closed the tap.'],
    } });
    const body = turnBody(draft);
    expect(SubmitTurnRequestSchema.safeParse(body).success).toBe(true);
    expect(body.text.original).toBe('  The tap is leaking.  ');
    expect(body.report).toEqual(draft.report);
    expect(turnBody(draft)).toEqual(body);
  });

  it('distinguishes an unknown outcome from an unavailable backend', () => {
    expect(outcomeOfError(new GuestApiError({ status: 0, type: 'timeout', operationId: 'submitTurn' })).kind).toBe('pending');
    expect(outcomeOfError(new GuestApiError({ status: 501, type: 'not_implemented', operationId: 'submitTurn' })).kind).toBe('not_available');
    expect(outcomeOfError(new GuestApiError({ status: 403, type: 'forbidden', operationId: 'submitTurn' })).kind).toBe('failed');
  });
});
