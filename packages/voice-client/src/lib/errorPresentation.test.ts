import { describe, expect, it } from 'vitest';
import { errorMessageForRole, isExpectedTransitionalAudioRejection } from './errorPresentation';

describe('participant error presentation', () => {
  it('classifies normal in-flight transition rejections without hiding genuine malformed input', () => {
    expect(isExpectedTransitionalAudioRejection('stale_epoch')).toBe(true);
    expect(isExpectedTransitionalAudioRejection('stale_sequence')).toBe(true);
    expect(isExpectedTransitionalAudioRejection('muted')).toBe(true);
    expect(isExpectedTransitionalAudioRejection('not_in_conversation')).toBe(true);
    expect(isExpectedTransitionalAudioRejection('invalid_audio')).toBe(false);
    expect(isExpectedTransitionalAudioRejection('rate_limited')).toBe(false);
    expect(isExpectedTransitionalAudioRejection('forbidden')).toBe(false);
  });

  it('keeps technical details operator-only and gives guests plain copy', () => {
    const error = { code: 'invalid_audio', message: 'Audio frame was not processed.' };
    expect(errorMessageForRole(error, 'operator')).toBe(error.message);
    expect(errorMessageForRole(error, 'guest')).not.toContain('Audio frame');
    expect(errorMessageForRole(error, 'guest')).toContain('try again');
    expect(errorMessageForRole({ code: 'socket-authorization', message: 'capability rejected' }, 'guest')).not.toContain('capability');
    expect(errorMessageForRole({ code: 'stop-send-failed', message: 'technical socket send failure' }, 'guest')).toContain('Reconnect, then try stop again');
  });
});
