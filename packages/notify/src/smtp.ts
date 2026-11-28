import nodemailer from 'nodemailer';
import type { DeliveryResult, Notifier, OutboundMessage } from './index.js';

/**
 * SMTP channel (CONTRACTS.md §6). Delivers one plain-text email per OutboundMessage.
 *
 * - Idempotent by `message.id` within this process: a delivered id is never sent again (the
 *   first result is returned), concurrent sends of one id share one attempt, and a failed id may
 *   be retried.
 * - Bounded: connection, greeting and socket timeouts plus an overall deadline per send.
 * - Honest: `delivered: true` only when the server accepted the recipient. A permanent SMTP
 *   reply (5xx) or a rejected recipient is `rejected`; anything else (network, timeout, 4xx) is
 *   `error`. `detail` carries a short code only, never addresses, credentials or message text.
 */

export interface SmtpNotifierOptions {
  /** `smtp://user:pass@host:587` (STARTTLS when offered) or `smtps://user:pass@host:465`. */
  readonly url: string;
  /** Sender, e.g. `Arbio Station <station@arbio.com>` or `station@arbio.com`. */
  readonly from: string;
  /** Overall deadline for one send in ms (default 15 000). */
  readonly timeoutMs?: number;
  /** How many delivered ids to remember for idempotency (default 10 000). */
  readonly rememberDelivered?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_REMEMBER = 10_000;
const CHANNEL = 'smtp';

/** Throws on a malformed SMTP_URL without echoing it (it can contain a password). */
export const parseSmtpUrl = (url: string): URL => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('SMTP_URL is not a valid URL (expected smtp://user:pass@host:587)');
  }
  if (parsed.protocol !== 'smtp:' && parsed.protocol !== 'smtps:') {
    throw new Error('SMTP_URL must start with smtp:// or smtps://');
  }
  if (!parsed.hostname) throw new Error('SMTP_URL has no host');
  return parsed;
};

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/;

/** The address part of `Name <addr>` or a bare `addr`. */
const fromAddress = (from: string): string | null => {
  const angle = /<([^<>]+)>\s*$/.exec(from);
  const addr = (angle?.[1] ?? from).trim();
  return ADDRESS.test(addr) ? addr : null;
};

/** RFC 5322 Message-ID derived from the idempotency key, so a resend is recognisable downstream. */
const messageIdFor = (id: string, from: string): string => {
  const domain = from.split('@')[1] ?? 'arbio-station.local';
  const local = id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'message';
  return `<${local}@${domain}>`;
};

const bodyOf = (message: OutboundMessage): string =>
  message.link ? `${message.text}\n\n${message.link}\n` : `${message.text}\n`;

interface SmtpErrorLike {
  readonly code?: unknown;
  readonly responseCode?: unknown;
}

const failureOf = (err: unknown): DeliveryResult => {
  const e = (typeof err === 'object' && err !== null ? err : {}) as SmtpErrorLike;
  const responseCode = typeof e.responseCode === 'number' ? e.responseCode : null;
  const code = typeof e.code === 'string' ? e.code.slice(0, 40) : null;
  if (responseCode !== null && responseCode >= 500) {
    return {
      delivered: false,
      channel: CHANNEL,
      reason: 'rejected',
      detail: `smtp_${responseCode}`,
    };
  }
  return {
    delivered: false,
    channel: CHANNEL,
    reason: 'error',
    detail: responseCode !== null ? `smtp_${responseCode}` : (code ?? 'unknown'),
  };
};

class Timeout extends Error {
  readonly code = 'ETIMEDOUT';
}

export const createSmtpNotifier = (options: SmtpNotifierOptions): Notifier => {
  parseSmtpUrl(options.url);
  const sender = fromAddress(options.from);
  if (!sender) throw new Error('SMTP_FROM must be an email address, optionally as "Name <addr>"');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const remember = options.rememberDelivered ?? DEFAULT_REMEMBER;
  const phase = Math.max(1, Math.floor(timeoutMs / 2));

  const transport = nodemailer.createTransport({
    url: options.url,
    connectionTimeout: phase,
    greetingTimeout: phase,
    socketTimeout: timeoutMs,
    socketCloseTimeout: 1_000,
    dnsTimeout: phase,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  /** Delivered results, oldest first (Map keeps insertion order), capped at `remember`. */
  const delivered = new Map<string, DeliveryResult>();
  /** In-flight attempts: a second send of the same id waits for the first. */
  const inFlight = new Map<string, Promise<DeliveryResult>>();

  const attempt = async (message: OutboundMessage): Promise<DeliveryResult> => {
    if (!ADDRESS.test(message.to.email)) {
      return {
        delivered: false,
        channel: CHANNEL,
        reason: 'rejected',
        detail: 'invalid_recipient',
      };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const info = await Promise.race([
        transport.sendMail({
          from: options.from,
          to: message.to.name
            ? { name: message.to.name, address: message.to.email }
            : message.to.email,
          subject: message.subject,
          text: bodyOf(message),
          messageId: messageIdFor(message.id, sender),
          headers: {
            'X-Arbio-Notification': message.kind,
            'Content-Language': message.locale,
            'Auto-Submitted': 'auto-generated',
          },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Timeout('send timed out')), timeoutMs);
        }),
      ]);
      const accepted = (info.accepted ?? []).map(String);
      if (accepted.length === 0) {
        return {
          delivered: false,
          channel: CHANNEL,
          reason: 'rejected',
          detail: 'recipient_rejected',
        };
      }
      return {
        delivered: true,
        channel: CHANNEL,
        providerId: typeof info.messageId === 'string' ? info.messageId : null,
      };
    } catch (err) {
      return failureOf(err);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    channel: CHANNEL,
    send: (message) => {
      const done = delivered.get(message.id);
      if (done) return Promise.resolve(done);
      const pending = inFlight.get(message.id);
      if (pending) return pending;
      const run = attempt(message).then((result) => {
        inFlight.delete(message.id);
        if (result.delivered) {
          delivered.set(message.id, result);
          if (delivered.size > remember) {
            const oldest = delivered.keys().next().value;
            if (oldest !== undefined) delivered.delete(oldest);
          }
        }
        return result;
      });
      inFlight.set(message.id, run);
      return run;
    },
  };
};
