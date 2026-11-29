import type { ArbioDataSource } from '../data/source.js';
import { backupKeyBoxCodes } from '../detectors/lock-battery.js';
import type { Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';

/**
 * Free text from outside (extraction summaries, partner notes, guest statements, staff notes)
 * is cleaned BEFORE it becomes an event: events are append-only and hash-chained, so nothing
 * that must not be stored may ever reach them (SECURITY.md). Removed:
 * - guest names of the reservations involved ("the guest"),
 * - e-mail addresses and phone numbers,
 * - anything that is said to be an access code: 3–8 digits shortly after a word like "code",
 *   "PIN", "key box" or "Türcode", and any 4–8 digits followed by # (keypad codes),
 * - every secret the data pack holds, by exact match (access codes, default lock codes, key
 *   box codes, wifi passwords), so non-numeric secrets are caught too.
 * Other numbers stay: years ("November 2026"), postcodes ("12047"), amounts ("1200 EUR"),
 * job ids, dates and times. Names match on Unicode letter boundaries (e.g. "Özil", "Zoë").
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+|\b00)\d[\d ()/-]{6,}\d|\b0\d{2,5}[ /-]\d[\d -]{4,}\d/g;
/** Keypad codes: digits typed with a trailing # ("9911#"). */
const HASH_CODE = /(?<![\p{L}\p{N}])\d{4,8}#/gu;
/** Words that announce a code (EN, DE, IT, FR). */
const CODE_WORD =
  /(?<![\p{L}\p{N}])(?:codes?|pins?|passcodes?|passwords?|passw[öo]rter|passwort|kennwort|zugangscode|t[üu]rcode|schl[üu]ssel(?:box|kasten|safe|tresor)?|key\s?box(?:es)?|lock\s?box(?:es)?|key\s?safe|tresor|codice|serrure)(?![\p{L}\p{N}])/giu;
/** How far after such a word a number still counts as the code ("code for the door is 4242"). */
const CODE_WINDOW = 40;
/** The window also ends with the sentence. */
const SENTENCE_END = /[.;!?\n](?:\s|$)/g;
const DIGITS = /(?<![\p{L}\p{N}.,:/-])\d{3,8}(?![\p{L}\p{N}:/]|[.,]\d)/gu;

/** Replaces numbers that follow a code word (within CODE_WINDOW characters) with [code]. */
const redactAnnouncedCodes = (text: string): string => {
  const windows: [number, number][] = [];
  for (const m of text.matchAll(CODE_WORD)) {
    const start = (m.index ?? 0) + m[0].length;
    SENTENCE_END.lastIndex = start;
    const end = SENTENCE_END.exec(text)?.index ?? text.length;
    windows.push([start, Math.min(end, start + CODE_WINDOW)]);
  }
  if (windows.length === 0) return text;
  return text.replace(DIGITS, (digits, offset: number) =>
    windows.some(([from, to]) => offset >= from && offset < to) ? '[code]' : digits,
  );
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const guestNamesOf = (
  data: ArbioDataSource,
  reservationIds: readonly string[],
): string[] => {
  const names = new Set<string>();
  for (const id of reservationIds) {
    const g = data.reservation(id)?.guest;
    if (!g) continue;
    for (const n of [g.fullName, g.firstName, g.lastName])
      if (n.trim().length > 1) names.add(n.trim());
  }
  // Longest first, so "Arjun Mehta" goes before "Arjun".
  return [...names].sort((a, b) => b.length - a.length);
};

const secretsCache = new WeakMap<ArbioDataSource, readonly string[]>();

const stringAt = (value: unknown, path: readonly string[]): string | null => {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' ? current : null;
};

/** Every secret the data pack holds (never logged or stored; used to strip them from text). */
export const packSecretsOf = (data: ArbioDataSource): readonly string[] => {
  const cached = secretsCache.get(data);
  if (cached) return cached;
  const out = new Set<string>();
  for (const unit of data.units()) {
    const wifi = stringAt(unit, ['profile', 'wifiDetails', 'password']);
    if (wifi) out.add(wifi);
    const steps = (unit as { accessInfo?: { checkInSteps?: unknown } }).accessInfo?.checkInSteps;
    if (Array.isArray(steps)) {
      for (const step of steps) {
        const code = stringAt(step, ['lock', 'defaultCode']);
        if (code) out.add(code);
      }
    }
    for (const c of backupKeyBoxCodes(unit.resourceId, data)) out.add(c.code);
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      for (const c of data.accessCodesForReservation(r.resourceId)) out.add(c.code);
    }
  }
  const secrets = [...out].filter((s) => s.trim().length >= 4).sort((a, b) => b.length - a.length);
  secretsCache.set(data, secrets);
  return secrets;
};

export const redactText = (text: string, names: readonly string[] = []): string => {
  let out = text.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
  for (const name of names) {
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'gu'),
      'the guest',
    );
  }
  return redactAnnouncedCodes(out.replace(HASH_CODE, '[code]'));
};

/** redactText plus the pack's own secrets (exact match), for text that becomes an event. */
export const redactForEvent = (
  text: string,
  data: ArbioDataSource,
  reservationIds: readonly string[],
): string => {
  let out = text;
  for (const secret of packSecretsOf(data)) out = out.split(secret).join('[code]');
  return redactText(out, guestNamesOf(data, reservationIds));
};

/**
 * The command with every free-text field cleaned (see above). Applied once in decide(), so no
 * handler can store raw outside text.
 */
export const redactCommand = (
  command: Command,
  state: Case | null,
  data: ArbioDataSource,
): Command => {
  const reservations = [...(state?.refs.reservationIds ?? [])];
  const clean = (text: string, extra: readonly string[] = []) =>
    redactForEvent(text, data, [...reservations, ...extra]);
  const opt = (text: string | undefined, extra: readonly string[] = []) =>
    text === undefined ? undefined : clean(text, extra);
  switch (command.type) {
    case 'OpenCaseFromGuestCase':
    case 'UpdateFacts': {
      const g = command.guestCase;
      const extra = [g.reservationId];
      return {
        ...command,
        guestCase: {
          ...g,
          title: clean(g.title, extra),
          summary: clean(g.summary, extra),
          symptoms: g.symptoms.map((s) => clean(s, extra)),
          selfHelpTried: g.selfHelpTried.map((s) => clean(s, extra)),
          guestRequests: g.guestRequests.map((r) =>
            r.detail === undefined ? r : { ...r, detail: clean(r.detail, extra) },
          ),
        },
      };
    }
    case 'AddInternalNote':
    case 'RecordExternalReport':
      return { ...command, text: clean(command.text) };
    case 'GuestReportsFixed':
    case 'GuestAnswers': {
      const text = opt(command.text, [command.reservationId]);
      return text === undefined ? command : { ...command, text };
    }
    case 'GuestReportsStillBroken':
      return { ...command, text: clean(command.text, [command.reservationId]) };
    case 'ConfirmFix':
    case 'RecordJobChange': {
      const note = opt(command.note);
      return note === undefined ? command : { ...command, note };
    }
    case 'ChangeStatus':
    case 'ReleaseTicket':
    case 'DeclineHandover':
    case 'HandOverTicket':
    case 'CancelSubticket':
    case 'Reopen':
    case 'Cancel':
    case 'RejectAction':
    case 'OverrideOwnerConsent':
    case 'BlockSubticket':
    case 'SetExpectedResolution':
      return { ...command, reason: clean(command.reason) };
    case 'LinkReservation':
      return { ...command, reason: clean(command.reason, [command.reservationId]) };
    case 'ProposeAction':
      return {
        ...command,
        reason: clean(command.reason),
        params: cleanParams(command.params, clean),
      };
    case 'ChangePriority':
      return {
        ...command,
        reason: clean(command.reason),
        reasons: command.reasons.map((r) => clean(r)),
      };
    case 'RecordOwnerReply': {
      const text = opt(command.text);
      return text === undefined ? command : { ...command, text };
    }
    case 'OpenSubticket':
      return {
        ...command,
        subticket: { ...command.subticket, description: clean(command.subticket.description) },
      };
    case 'CompleteSubticket': {
      const outcome = opt(command.outcome);
      return outcome === undefined ? command : { ...command, outcome };
    }
    case 'RaiseWarning':
      return { ...command, message: clean(command.message) };
    case 'RequestOwnerConsent':
      return { ...command, purpose: clean(command.purpose) };
    case 'ExecuteAction': {
      const result = opt(command.result);
      return result === undefined ? command : { ...command, result };
    }
    case 'RecordDecision': {
      const reason = command.decision.reason;
      return reason === null
        ? command
        : { ...command, decision: { ...command.decision, reason: clean(reason) } };
    }
    case 'OpenProactiveCase': {
      const p = command.proposal;
      const extra = p.affectedReservations.map((r) => r.reservationId);
      return {
        ...command,
        proposal: {
          ...p,
          title: clean(p.title, extra),
          notes: p.notes.map((n) => clean(n, extra)),
          subtickets: p.subtickets.map((t) => ({ ...t, description: clean(t.description, extra) })),
          warnings: p.warnings.map((w) => ({ ...w, message: clean(w.message, extra) })),
        },
      };
    }
    case 'OpenStaffCase': {
      const t = command.ticket;
      const extra = t.reservationId ? [t.reservationId] : [];
      return {
        ...command,
        ticket: { ...t, title: clean(t.title, extra), description: clean(t.description, extra) },
      };
    }
    default:
      return command;
  }
};

/** String values of action params are free text too (scalars only, see ActionParamsSchema). */
const cleanParams = <P extends Record<string, string | number | boolean | null>>(
  params: P,
  clean: (text: string) => string,
): P =>
  Object.fromEntries(
    Object.entries(params).map(([k, v]) =>
      // Ids and enum-like values (rsv-…, 15:00, 2026-11-28) are not free text.
      typeof v === 'string' && /\s/.test(v) ? [k, clean(v)] : [k, v],
    ),
  ) as P;
