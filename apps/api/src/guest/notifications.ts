import { createHash } from 'node:crypto';
import {
  type DomainEvent,
  type GuestCase,
  type GuestNotification,
  GuestNotificationSchema,
  type GuestRequest,
  type RequestContext,
} from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { GuestError } from './errors.js';
import { guestNotificationReads } from './schema.js';
import { requireGuestScope } from './session.js';

/**
 * In-app guest notifications (G-008), derived from what already happened to the guest's own
 * cases (domain events) and requests (decisions), with closed templates. Ids are stable
 * (`ntf_` + hash of tenant, reservation and source event), so the read state survives restarts
 * and a notification is produced at most once per event. Push/SMS/email delivery is not here:
 * that is a channel adapter job (I-003).
 */

const idOf = (ctx: RequestContext, reservationId: string, source: string) =>
  `ntf_${createHash('sha256').update(`${ctx.tenantId}|${reservationId}|${source}`).digest('hex').slice(0, 32)}`;

type Draft = Omit<GuestNotification, 'readAt'>;

const caseNotice = (
  e: DomainEvent,
  topic: string,
): Pick<Draft, 'title' | 'body' | 'kind'> | null => {
  if (e.type === 'case.opened') {
    return {
      kind: 'case_update',
      title: `${topic}: received`,
      body: 'We received your report and are on it.',
    };
  }
  if (e.type === 'handoff.required') {
    return {
      kind: 'case_update',
      title: `${topic}: with our team`,
      body: 'A member of our team is taking over your case and will follow up.',
    };
  }
  if (e.type !== 'case.state_changed') return null;
  switch (e.data.to) {
    case 'investigating':
      return ['resolved', 'failed', 'cancelled'].includes(e.data.from) ||
        e.data.reason.includes('reopen')
        ? {
            kind: 'case_update',
            title: `${topic}: reopened`,
            body: 'We reopened your case and are looking into it again.',
          }
        : null;
    case 'needs_human':
      return e.data.reason !== 'approval_required' &&
        (e.data.escalation !== null ||
          e.data.reason.includes('escalat') ||
          e.data.reason === 'guest_requested_human')
        ? {
            kind: 'case_update',
            title: `${topic}: with our team`,
            body: 'A member of our team is looking into your case and will follow up.',
          }
        : null;
    case 'verifying':
      return {
        kind: 'case_update',
        title: `${topic}: please check`,
        body: 'We think it is fixed. Please tell us whether it works again.',
      };
    case 'waiting':
      return e.data.waitingOn === 'guest'
        ? {
            kind: 'case_update',
            title: `${topic}: we need your answer`,
            body: 'Please open the case and reply.',
          }
        : null;
    case 'resolved':
      return {
        kind: 'case_update',
        title: `${topic}: resolved`,
        body: 'This is resolved. Thank you for your patience.',
      };
    case 'failed':
      return {
        kind: 'case_update',
        title: `${topic}: we will contact you`,
        body: 'We could not fix this remotely. Our team will contact you.',
      };
    case 'cancelled':
      return {
        kind: 'case_update',
        title: `${topic}: closed`,
        body: 'This case was closed. Contact us if you still need help.',
      };
    default:
      return null;
  }
};

const REQUEST_LABEL: Record<GuestRequest['kind'], string> = {
  late_checkout: 'Late check-out',
  early_checkin: 'Early check-in',
  extend_stay: 'Stay extension',
  extra_cleaning: 'Extra cleaning',
  item_request: 'Item request',
  parking: 'Parking',
  other: 'Your request',
};

export const deriveNotifications = (
  ctx: RequestContext,
  reservationId: string,
  cases: readonly { readonly view: GuestCase; readonly events: readonly DomainEvent[] }[],
  requests: readonly GuestRequest[],
): Draft[] => {
  const out: Draft[] = [];
  for (const { view, events } of cases) {
    for (const e of events) {
      const notice = caseNotice(e, view.topic);
      if (notice) {
        out.push({
          id: idOf(ctx, reservationId, `event:${e.id}`),
          ...notice,
          caseId: view.caseId,
          createdAt: e.occurredAt,
        });
      }
    }
  }
  for (const r of requests) {
    if ((r.status === 'approved' || r.status === 'declined') && r.decidedAt) {
      out.push({
        id: idOf(ctx, reservationId, `request:${r.id}:${r.status}`),
        kind: 'request_update',
        title: `${REQUEST_LABEL[r.kind]}: ${r.status}`,
        body:
          r.status === 'approved'
            ? 'Your request was approved.'
            : 'We could not approve this request. Contact us if you need help.',
        caseId: r.caseId,
        createdAt: r.decidedAt,
      });
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
};

export const withReadState = async (
  db: Db,
  ctx: RequestContext,
  drafts: readonly Draft[],
): Promise<GuestNotification[]> => {
  const actor = requireGuestScope(ctx, 'guest:notifications:read');
  const reads = await db
    .select({ id: guestNotificationReads.notificationId, readAt: guestNotificationReads.readAt })
    .from(guestNotificationReads)
    .where(
      and(
        eq(guestNotificationReads.tenantId, ctx.tenantId),
        eq(guestNotificationReads.reservationId, actor.reservationId),
      ),
    );
  const readAt = new Map(reads.map((r) => [r.id, r.readAt.toISOString()]));
  return drafts.map((d) =>
    GuestNotificationSchema.parse({ ...d, readAt: readAt.get(d.id) ?? null }),
  );
};

/** Marks one of the guest's own notifications read (404 for any id that is not theirs). */
export const markRead = async (
  deps: { readonly db: Db; readonly now: Date },
  ctx: RequestContext,
  current: readonly GuestNotification[],
  notificationId: string,
): Promise<GuestNotification> => {
  const actor = requireGuestScope(ctx, 'guest:notifications:write');
  const n = current.find((x) => x.id === notificationId);
  if (!n) throw new GuestError('not_found', 404, 'Notification not found');
  if (n.readAt) return n;
  await deps.db
    .insert(guestNotificationReads)
    .values({
      tenantId: ctx.tenantId,
      reservationId: actor.reservationId,
      notificationId,
      readAt: deps.now,
    })
    .onConflictDoNothing();
  return GuestNotificationSchema.parse({ ...n, readAt: deps.now.toISOString() });
};
