/**
 * Public interface of the guest portal module (W6): guest-safe projections only (G-005).
 * Framework-agnostic services; routes.ts is the thin HTTP adapter.
 */
export { approvedReleaseIn, RELEASE_TOOL_ID } from './backup-code.js';
export {
  type CaseEventsReader,
  caseHistoryReader,
  guestCaseDetailOf,
  guestStagesOf,
  guestTimelineOf,
} from './cases.js';
export { createGuestServiceFromCore } from './composition.js';
export type { GuestConversationPort, GuestTurnInput, TurnAck } from './conversation-port.js';
export { GuestError } from './errors.js';
export { type GuestPage, type GuestPageQuery, guestPage } from './paging.js';
export { REQUEST_TOOL } from './requests.js';
export { guestNotificationReads, guestRequests } from './schema.js';
export {
  createGuestService,
  type GuestReplyBody,
  type GuestService,
  type GuestServiceDeps,
} from './service.js';
export {
  type GuestCredential,
  resolveGuestContext,
  STAY_GRACE_MS,
} from './session.js';
export { guestStayOf, insideBookingWindow, localDate, stageOf } from './stay.js';
