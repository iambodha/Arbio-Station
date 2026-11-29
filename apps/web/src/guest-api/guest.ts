import {
  AttachmentUploadSchema,
  ConversationCreatedSchema,
  type CreateAttachmentRequestSchema,
  type CreateConversationRequestSchema,
  type CreateGuestRequestRequestSchema,
  type GuestBackupCodeRelease,
  GuestBackupCodeReleaseSchema,
  type GuestCase,
  type GuestCaseDetail,
  GuestCaseDetailSchema,
  GuestCasePageSchema,
  type GuestNotification,
  GuestNotificationPageSchema,
  GuestNotificationSchema,
  type GuestReplyRequestSchema,
  type GuestRequest,
  GuestRequestPageSchema,
  GuestRequestSchema,
  type GuestStay,
  GuestStaySchema,
  type PageMeta,
  type SubmitTurnRequestSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import type { z } from 'zod';
import { guestRequest } from './http';
import { turnKey } from './ids';

/** Every guest endpoint the portal uses, one function each. Bodies/responses are contract types. */

export type GuestReplyBody = z.infer<typeof GuestReplyRequestSchema>;
export type CreateGuestRequestBody = z.infer<typeof CreateGuestRequestRequestSchema>;
export type CreateConversationBody = z.infer<typeof CreateConversationRequestSchema>;
export type SubmitTurnBody = z.infer<typeof SubmitTurnRequestSchema>;
export type CreateAttachmentBody = z.infer<typeof CreateAttachmentRequestSchema>;
export type TurnAck = z.infer<typeof TurnAckSchema>;
export type ConversationCreated = z.infer<typeof ConversationCreatedSchema>;
export type AttachmentUpload = z.infer<typeof AttachmentUploadSchema>;
export type { GuestBackupCodeRelease, GuestCase, GuestCaseDetail, GuestNotification, GuestRequest, GuestStay };

const PAGE_LIMIT = 100;
const MAX_PAGES = 5;

/** Follows `meta.nextCursor` (at most MAX_PAGES pages): guests have a handful of items. */
async function collect<T>(fetchPage: (cursor: string | null) => Promise<{ data: T[]; meta: PageMeta }>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await fetchPage(cursor);
    out.push(...page.data);
    if (!page.meta.hasMore || !page.meta.nextCursor) break;
    cursor = page.meta.nextCursor;
  }
  return out;
}
const pageQuery = (cursor: string | null) => ({ limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) });

// --- reads -----------------------------------------------------------------------------------

export const getStay = (signal?: AbortSignal): Promise<GuestStay> => guestRequest('getGuestStay', GuestStaySchema, { signal });

export const listCases = (signal?: AbortSignal): Promise<GuestCase[]> =>
  collect<GuestCase>((cursor) => guestRequest('listGuestCases', GuestCasePageSchema, { query: pageQuery(cursor), signal }));

/** Exactly this case: a 404 is a 404, never another case (G-003). */
export const getCase = (caseId: string, signal?: AbortSignal): Promise<GuestCaseDetail> =>
  guestRequest('getGuestCase', GuestCaseDetailSchema, { params: { caseId }, signal });

export const listRequests = (signal?: AbortSignal): Promise<GuestRequest[]> =>
  collect<GuestRequest>((cursor) => guestRequest('listGuestRequests', GuestRequestPageSchema, { query: pageQuery(cursor), signal }));

export const listNotifications = (signal?: AbortSignal): Promise<GuestNotification[]> =>
  collect<GuestNotification>((cursor) => guestRequest('listGuestNotifications', GuestNotificationPageSchema, { query: pageQuery(cursor), signal }));

// --- commands (each needs the caller's Idempotency-Key) ---------------------------------------

export const replyToCase = (caseId: string, body: GuestReplyBody, idempotencyKey: string): Promise<TurnAck> =>
  guestRequest('replyToGuestCase', TurnAckSchema, { params: { caseId }, body, idempotencyKey });

export const createRequest = (body: CreateGuestRequestBody, idempotencyKey: string): Promise<GuestRequest> =>
  guestRequest('createGuestRequest', GuestRequestSchema, { body, idempotencyKey });

export const cancelRequest = (requestId: string, idempotencyKey: string): Promise<GuestRequest> =>
  guestRequest('cancelGuestRequest', GuestRequestSchema, { params: { requestId }, body: {}, idempotencyKey });

export const markNotificationRead = (notificationId: string, idempotencyKey: string): Promise<GuestNotification> =>
  guestRequest('markGuestNotificationRead', GuestNotificationSchema, { params: { notificationId }, body: {}, idempotencyKey });

/** The ONLY response with an access code. Callers keep it in component state only: never cached or stored. */
export const revealBackupCode = (idempotencyKey: string): Promise<GuestBackupCodeRelease> =>
  guestRequest('revealBackupCode', GuestBackupCodeReleaseSchema, { body: {}, idempotencyKey });

export const createConversation = (body: CreateConversationBody, idempotencyKey: string): Promise<ConversationCreated> =>
  guestRequest('createConversation', ConversationCreatedSchema, { body, idempotencyKey });

/** Idempotency-Key is always `<turnId>:<revision>` (contract rule for submitTurn). */
export const submitTurn = (conversationId: string, body: SubmitTurnBody): Promise<TurnAck> =>
  guestRequest('submitTurn', TurnAckSchema, { params: { conversationId }, body, idempotencyKey: turnKey(body.turnId, body.revision) });

export const createAttachment = (conversationId: string, body: CreateAttachmentBody, idempotencyKey: string): Promise<AttachmentUpload> =>
  guestRequest('createAttachment', AttachmentUploadSchema, { params: { conversationId }, body, idempotencyKey });
