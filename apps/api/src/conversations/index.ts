/**
 * Public interface of the `conversations` module (W4): one conversation model for voice, web chat
 * and the staff copilot. Other modules import from here only. See docs/architecture/ownership.md.
 */
export { CONFIRM_OPTIONS, type GuestLine, guestLine } from './messages.js';
export { REDACTED_SECRET, scrubTurnText } from './scrub.js';
export { ConversationService, type ConversationServiceDeps } from './service.js';
export { caseTranscriptItems } from './transcript.js';
