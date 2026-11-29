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
 * - anything that looks like an access code (4–6 digits, optionally with #),
 * - every secret the data pack holds, by exact match (access codes, default lock codes, key
 *   box codes, wifi passwords), so non-numeric secrets are caught too.
 * Longer numbers (job ids, amounts with decimals, dates, times) stay.
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+|\b00)\d[\d ()/-]{6,}\d|\b0\d{2,5}[ /-]\d[\d -]{4,}\d/g;
const CODE = /(?<![\w.:/-])\d{4,6}#?(?![\w.:/-])/g;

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
  for (const name of names)
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(name)}(?![\\p{L}\\p{N}\\p{M}])`, 'gu'),
      'the guest',
    );
  return out.replace(CODE, '[code]');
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
    case 'ExecuteAction': {
      const proof = command.proof;
      if (!proof) return command;
      if (proof.kind === 'human_assertion')
        return {
          ...command,
          proof: {
            ...proof,
            assertion: { ...proof.assertion, statement: clean(proof.assertion.statement) },
          },
        };
      // Retain only evidence identifiers in legacy receipts; raw provider responses belong
      // in the restricted evidence store, not legacy searchable ticket snapshots.
      return { ...command, proof: { ...proof, receipt: { ...proof.receipt, result: null } } };
    }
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
    case 'ChangePriority':
      return {
        ...command,
        reason: clean(command.reason),
        reasons: command.reasons.map((reason) => clean(reason)),
      };
    case 'BlockSubticket':
      return { ...command, reason: clean(command.reason) };
    case 'CompleteSubticket': {
      const outcome = opt(command.outcome);
      return outcome === undefined ? command : { ...command, outcome };
    }
    case 'RequestOwnerConsent':
      return { ...command, purpose: clean(command.purpose) };
    case 'RecordOwnerReply': {
      const text = opt(command.text);
      return text === undefined ? command : { ...command, text };
    }
    case 'LinkReservation':
      return { ...command, reason: clean(command.reason, [command.reservationId]) };
    case 'SetExpectedResolution':
      return { ...command, reason: clean(command.reason) };
    case 'RaiseWarning':
      return { ...command, message: clean(command.message) };
    case 'ChangeStatus':
    case 'ReleaseTicket':
    case 'DeclineHandover':
    case 'HandOverTicket':
    case 'CancelSubticket':
    case 'Reopen':
    case 'Cancel':
    case 'RejectAction':
    case 'OverrideOwnerConsent':
    case 'ProposeAction':
      return { ...command, reason: clean(command.reason) };
    default:
      return command;
  }
};
