import type { Role } from '@arbio-station/voice-contracts';
import type { ClientError } from './sessionReducer';

const TRANSITIONAL_AUDIO_REJECTIONS = new Set(['muted', 'stale_epoch', 'stale_sequence', 'not_in_conversation']);

/** Frames already in flight through a normal mode/mute transition are expected noise, not a guest-facing failure. */
export function isExpectedTransitionalAudioRejection(code: string): boolean {
  return TRANSITIONAL_AUDIO_REJECTIONS.has(code);
}

/**
 * Participant-facing error copy stays plain and never exposes socket/capability or
 * provider internals. Operators receive the sanitised technical detail instead.
 */
export function errorMessageForRole(error: ClientError, role: Role): string {
  if (role === 'operator') return error.message;

  if (error.code === 'audio-backpressure') {
    return 'The connection could not keep up with the microphone. Some very recent speech may be missing; please repeat it if needed.';
  }
  if (error.code === 'stop-send-failed') {
    return 'The stop request could not be sent because the session connection is interrupted. Reconnect, then try stop again.';
  }
  if (error.code === 'invalid_audio' || error.code === 'invalid_epoch' || error.code === 'rate_limited' || error.code === 'storage_limited') {
    return 'Some recent input could not be used. Please try again; the earlier conversation is preserved.';
  }
  if (error.code.startsWith('socket')) {
    return 'The session connection was interrupted. Earlier conversation is preserved, and very recent speech may need to be repeated.';
  }
  if (error.code.includes('microphone') || error.code === 'NotAllowedError' || error.code === 'NotFoundError' || error.code === 'OverconstrainedError') {
    return 'The microphone could not be started. Check browser permission and device availability, then try again.';
  }
  if (error.code.startsWith('vonage') || error.code.startsWith('peer')) {
    return 'The direct voice connection is not available yet. Captions and typed messages can still be used.';
  }
  return 'Something went wrong. Please try again; the earlier conversation is preserved.';
}
