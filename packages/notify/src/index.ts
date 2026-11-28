/**
 * Outbound notifications (FROZEN CONTRACT, docs/product/CONTRACTS.md §6).
 *
 * apps/api decides WHEN to notify (guest status changes, urgent staff alerts) and builds the
 * message from templates. This package only DELIVERS it. The platform workstream implements the
 * SMTP channel; until a channel is configured the API uses `disabledNotifier` and records
 * `delivered: false` with reason `not_configured` (honest, never pretends to have sent).
 */

export type NotificationKind =
  | 'guest_status_changed'
  | 'guest_message'
  | 'staff_urgent_ticket'
  | 'staff_handover';

export interface OutboundMessage {
  /** Idempotency key: the same id is never delivered twice. */
  readonly id: string;
  readonly kind: NotificationKind;
  readonly to: { readonly email: string; readonly name?: string };
  readonly locale: string;
  readonly subject: string;
  /** Plain text. Never contains access codes or Wi-Fi passwords. */
  readonly text: string;
  /** Optional deep link (guest link without token, or /ops/tickets/:id). */
  readonly link?: string;
  readonly ticketId?: string;
}

export type DeliveryResult =
  | { readonly delivered: true; readonly channel: string; readonly providerId: string | null }
  | {
      readonly delivered: false;
      readonly channel: string;
      readonly reason: 'not_configured' | 'rejected' | 'error';
      readonly detail?: string;
    };

export interface Notifier {
  readonly channel: string;
  send(message: OutboundMessage): Promise<DeliveryResult>;
}

/** No channel configured: never sends, says so. */
export const disabledNotifier: Notifier = {
  channel: 'none',
  send: async () => ({ delivered: false, channel: 'none', reason: 'not_configured' }),
};

export interface NotifierEnv {
  readonly SMTP_URL?: string | undefined;
  readonly SMTP_FROM?: string | undefined;
}

/**
 * The notifier for this process. FROZEN signature: apps/api calls it once at boot.
 * Until the SMTP channel lands (platform workstream) it returns `disabledNotifier`.
 */
export const notifierFromEnv = (_env: NotifierEnv): Notifier => disabledNotifier;
