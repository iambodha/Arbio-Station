import type {
  BuildingOccupancy,
  CaseIntakePayload,
  GuestTicketStatusView,
  KbUpdateDraft,
  ParentTicket,
  ProactiveSignal,
  SourceReference,
  Team
} from '@arbio-station/voice-contracts';
import {
  ArbioOpsStore,
  createArbioOpsStore,
  normalizeCityName,
  type EmailRecord,
  type GuestUnitContext,
  type OwnerConstraint,
  type RosterAssignee,
  type StaffUnitContext
} from '@arbio-station/arbio-ops';
import {
  createTriagePipeline,
  type CaseChannel,
  type CaseLanguage,
  type CaseReporter,
  type OnCallShiftInfo,
  type SystemOneConfig,
  type TranscriptTurn,
  type TriageContext,
  type TriagePipeline,
  type TriagePipelineInput
} from '@arbio-station/triage';
import {
  TicketError,
  TicketService,
  createTicketService,
  inferTargetLayerFromScope
} from '@arbio-station/v2t-tickets';
import {
  ArbioMcpError,
  type ArbioMcpHandlers,
  type CheckBuildingOccupancyInput,
  type GetOncallRosterInput,
  type ListGuestTicketsInput,
  type ListStaffTicketsInput,
  type OncallMember,
  type OncallRosterResult,
  type ProposeKbUpdateInput,
  type ResolveContextInput,
  type ResolvedUnitContext,
  type ScanProactiveSignalsInput,
  type SubmitCaseResult,
  type TriageAndBuildCaseInput,
  type UnitResourceEntry
} from './types.js';

export type TriagePipelineConfig = SystemOneConfig;

export interface CreateLiveArbioMcpHandlersOptions {
  arbioDataDir?: string;
  ticketDataDir?: string;
  triageConfig?: TriagePipelineConfig;
  allowLiveTriage?: boolean;
  /** Optional pre-constructed stores/services for advanced composition or testing. */
  arbioOps?: ArbioOpsStore;
  triage?: TriagePipeline;
  tickets?: TicketService;
}

export interface LiveArbioMcpContext {
  handlers: ArbioMcpHandlers;
  arbioOps: ArbioOpsStore;
  triage: TriagePipeline;
  tickets: TicketService;
}

const STAFF_ONLY_KB_TAGS = new Set(['owner', 'history', 'internal']);

const ALL_ROSTER_TEAMS: readonly Team[] = [
  'guest-support',
  'property-management',
  'local-ops',
  'central-ops',
  'guest-experience',
  'finops',
  'cleaning',
  'maintenance',
  'owner-relations',
  'building-management'
];

const GLOBAL_TEAMS = new Set<Team>([
  'guest-support',
  'central-ops',
  'guest-experience',
  'finops',
  'finance'
]);

const TRIAGE_ROSTER_TEAMS: readonly Team[] = [
  'guest-support',
  'property-management',
  'local-ops',
  'cleaning',
  'maintenance',
  'owner-relations',
  'central-ops',
  'guest-experience',
  'finops',
  'building-management',
  'vendor'
];

const SUPPORTED_CASE_LANGUAGES = new Set<CaseLanguage>(['en', 'de', 'fr', 'it']);

const HEATING_QUOTE_KEYWORDS =
  /\b(gastherme|therme|vaillant|heizung|warmwasser|boiler|heating|hot\s+water|radiator|heizkörper|cold|kalt|f\.?28|f\.?29|f\.?22|f\.?75|kowalczyk)\b/i;

const GENERAL_REPAIR_KEYWORDS =
  /\b(repair|reparatur|broken|kaputt|defekt|defect|leak|leck|wasser|mould|mold|schimmel|technician|handwerker|plumber|electrician|appliance|washing\s+machine|dishwasher|oven|boiler|therme|heating|heizung|exchange|austausch|replace)\b/i;

const QUOTE_EMAIL_KEYWORDS =
  /\b(angebot|quote|kostenvoranschlag|austausch|reparatur|montage|surcharge|call\s*out|brutto|netto)\b/i;

function normalizeIsoTimestamp(raw: string | undefined, fallback: string): string {
  if (!raw || !raw.trim()) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T10:00:00+01:00`;
  }
  return trimmed;
}

function extractDatePart(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match?.[1] ?? iso.slice(0, 10);
}

function parseNumericToken(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;

  // German format: 4.380,00 or 4.380
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const val = Number(normalized);
    return Number.isFinite(val) ? val : null;
  }
  // English format: 4,380.00 or 4,380
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) {
    const normalized = cleaned.replace(/,/g, '');
    const val = Number(normalized);
    return Number.isFinite(val) ? val : null;
  }
  // Decimal with comma: 180,50
  if (/^\d+,\d{1,2}$/.test(cleaned)) {
    const val = Number(cleaned.replace(',', '.'));
    return Number.isFinite(val) ? val : null;
  }
  // Plain integer or dot decimal: 300, 4380, 180.50
  if (/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

function extractEurAmounts(text: string): number[] {
  const results: number[] = [];
  const afterCurrencyRe = /\b(\d[\d.,]*)\s*(?:EUR|€|euro?s?)\b/gi;
  const beforeCurrencyRe = /€\s*(\d[\d.,]*)\b/gi;

  for (const re of [afterCurrencyRe, beforeCurrencyRe]) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const token = match[1];
      if (!token) continue;
      const val = parseNumericToken(token);
      if (val !== null && val > 0) {
        results.push(val);
      }
    }
  }

  return results;
}

/**
 * Extracts a staff-private estimated repair/vendor cost quote (in EUR) from matching unit emails
 * (such as the Kowalczyk 4,380 EUR Vaillant Gastherme replacement quote on Lindenhof Loft 31)
 * or explicit repair quote amounts mentioned in the conversation text.
 */
function extractEstimatedCostEur(
  emails: readonly EmailRecord[],
  conversationText: string
): number | undefined {
  let maxCost: number | undefined;
  const recordCost = (amount: number): void => {
    if (amount > 0 && (maxCost === undefined || amount > maxCost)) {
      maxCost = amount;
    }
  };

  for (const email of emails) {
    if (/noreply@partner-invoices/i.test(email.from.email)) {
      continue;
    }
    const emailText = `${email.subject}\n${email.body}`;
    if (!QUOTE_EMAIL_KEYWORDS.test(emailText)) {
      continue;
    }

    const emailIsHeating = HEATING_QUOTE_KEYWORDS.test(emailText);
    const domainMatches = emailIsHeating
      ? HEATING_QUOTE_KEYWORDS.test(conversationText)
      : GENERAL_REPAIR_KEYWORDS.test(conversationText);

    if (!domainMatches) {
      continue;
    }

    for (const amount of extractEurAmounts(emailText)) {
      recordCost(amount);
    }
  }

  if (/\b(quote|angebot|cost|surcharge|call\s*out|repair|reparatur|boiler|therme|technician|handwerker|replace|austausch)\b/i.test(conversationText)) {
    for (const amount of extractEurAmounts(conversationText)) {
      if (amount >= 50) {
        recordCost(amount);
      }
    }
  }

  return maxCost;
}

function detectCaseLanguage(text: string, fallback?: string): CaseLanguage {
  const lower = text.toLowerCase();
  const deHits = (
    lower.match(/\b(heizung|warmwasser|wohnung|therme|fehler|kalt|schlüssel|tür|kleinkind|bitte|nicht|wir|haben|ist|keine|dusche|schimmel)\b/g) ??
    []
  ).length;
  const frHits = (
    lower.match(/\b(bonjour|chauffage|eau\s+chaude|appartement|clé|porte|moisissure|douche|merci|nous|pas|très|froid)\b/g) ??
    []
  ).length;
  const itHits = (
    lower.match(/\b(ciao|buongiorno|riscaldamento|acqua\s+calda|appartamento|chiave|porta|doccia|grazie|non|freddo|problema)\b/g) ??
    []
  ).length;

  const maxHits = Math.max(deHits, frHits, itHits);
  if (maxHits >= 2) {
    if (deHits === maxHits) return 'de';
    if (frHits === maxHits) return 'fr';
    return 'it';
  }

  if (fallback) {
    const normalized = fallback.trim().toLowerCase().slice(0, 2) as CaseLanguage;
    if (SUPPORTED_CASE_LANGUAGES.has(normalized)) {
      return normalized;
    }
  }

  return 'en';
}

function buildGuestSources(ctx: GuestUnitContext): SourceReference[] {
  return ctx.knowledgeArticles.map((article) => ({
    id: article.resourceId,
    title: article.title,
    unitId: ctx.unitId,
    version: article.layer,
    excerpt: article.body.slice(0, 400),
    kind: 'house',
    maySpeak: true,
    mayDisplay: true
  }));
}

function buildStaffSources(ctx: StaffUnitContext): SourceReference[] {
  return ctx.knowledgeArticles.map((article) => {
    const isStaffOnly =
      !article.aiEligible ||
      article.supersededByConflict ||
      article.tags.some((t) => STAFF_ONLY_KB_TAGS.has(t.toLowerCase()));
    return {
      id: article.resourceId,
      title: article.title,
      unitId: ctx.unitId,
      version: `rev-${article.revision} (${article.layer})`,
      excerpt: article.body.slice(0, 400),
      kind: isStaffOnly ? 'history' : 'house',
      maySpeak: !isStaffOnly,
      mayDisplay: !isStaffOnly
    };
  });
}

function toOncallMember(assignee: RosterAssignee, extraNote?: string): OncallMember {
  const contactChannel = [assignee.phone, assignee.email].filter(Boolean).join(' / ');
  const noteParts: string[] = [];
  if (assignee.contactNote) {
    noteParts.push(assignee.contactNote);
  }
  if (assignee.languages.length > 0) {
    noteParts.push(`Languages: ${assignee.languages.join(', ')}`);
  }
  if (extraNote) {
    noteParts.push(extraNote);
  }

  const shiftWindowMatch = assignee.contactNote.split(' · ')[0]?.trim();

  return {
    id:
      assignee.personId ??
      `roster-${assignee.team}-${(assignee.city ?? 'global').toLowerCase().replace(/\s+/g, '-')}`,
    name: assignee.name,
    team: assignee.team,
    role: assignee.role,
    ...(assignee.city ? { city: assignee.city } : {}),
    shiftStatus: assignee.shiftStatus,
    ...(shiftWindowMatch ? { shiftWindow: shiftWindowMatch } : {}),
    ...(contactChannel ? { contactChannel } : {}),
    ...(noteParts.length > 0 ? { notes: noteParts.join(' | ') } : {})
  };
}

function buildLanguageBackupNote(arbioOps: ArbioOpsStore, atIso: string): string | undefined {
  const notes: string[] = [];
  for (const lang of ['fr', 'it'] as const) {
    const speakers = arbioOps.findLanguageSpeakers(lang, atIso);
    const lead = speakers[0];
    if (lead) {
      notes.push(`${lang.toUpperCase()} speaker: ${lead.name} (${lead.shiftStatus})`);
    }
  }
  return notes.length > 0 ? notes.join('; ') : undefined;
}

function buildOnCallByTeam(
  arbioOps: ArbioOpsStore,
  city: string,
  atIso: string
): Partial<Record<Team, OnCallShiftInfo>> {
  const map: Partial<Record<Team, OnCallShiftInfo>> = {};
  for (const team of TRIAGE_ROSTER_TEAMS) {
    const assignee = arbioOps.resolveOnCallAssignee(team, city, atIso);
    map[team] = {
      owner: assignee.name,
      shiftStatus: assignee.shiftStatus,
      note: assignee.contactNote
    };
  }
  return map;
}

function buildPrimaryOwnerFields(
  constraints: readonly OwnerConstraint[]
): Partial<
  Pick<
    TriageContext,
    | 'ownerName'
    | 'ownerEmail'
    | 'ownerPhone'
    | 'ownerApprovalThresholdEur'
    | 'ownerRequiresApprovalBeforeWork'
  >
> {
  const primary = constraints[0];
  if (!primary) return {};

  return {
    ownerName: primary.contactPerson ?? primary.ownerName,
    ...(primary.email ? { ownerEmail: primary.email } : {}),
    ...(primary.phone ? { ownerPhone: primary.phone } : {}),
    ...(primary.repairApprovalThresholdEur !== undefined
      ? { ownerApprovalThresholdEur: primary.repairApprovalThresholdEur }
      : {}),
    ownerRequiresApprovalBeforeWork: primary.requiresPreWorkConsent
  };
}

function formatStayIso(dateStr: string, timeStr: string | undefined, fallbackTime: string): string {
  const hhmm = timeStr && /^\d{1,2}:\d{2}$/.test(timeStr.trim()) ? timeStr.trim().padStart(5, '0') : fallbackTime;
  return `${dateStr}T${hhmm}:00+01:00`;
}

function buildTranscriptTurns(
  input: TriageAndBuildCaseInput,
  reporter: CaseReporter
): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];

  if (input.messages && input.messages.length > 0) {
    for (let i = 0; i < input.messages.length; i += 1) {
      const m = input.messages[i]!;
      turns.push({
        id: `msg-${i + 1}`,
        speaker: m.speaker,
        text: m.text,
        ...(m.photoId ? { photoId: m.photoId } : {})
      });
    }
  } else if (input.transcript) {
    turns.push({
      id: 'turn-1',
      speaker: reporter,
      text: input.transcript
    });
  } else if (input.summary) {
    turns.push({
      id: 'turn-1',
      speaker: reporter,
      text: input.summary
    });
  }

  if (
    input.summary &&
    turns.length > 0 &&
    !turns.some((t) => t.text.toLowerCase().includes(input.summary!.toLowerCase().slice(0, 40)))
  ) {
    turns.push({
      id: `summary-${turns.length + 1}`,
      speaker: 'staff',
      text: `Issue summary: ${input.summary}`
    });
  }

  return turns;
}

function wrapTicketError(error: unknown): never {
  if (error instanceof TicketError) {
    throw new ArbioMcpError(error.code, error.message);
  }
  throw error;
}

/**
 * Wires all 8 Arbio MCP tools and unit resource discovery to the real Wave 1 packages:
 *   - `@arbio-station/arbio-ops` (`ArbioOpsStore`)
 *   - `@arbio-station/triage` (`TriagePipeline`)
 *   - `@arbio-station/v2t-tickets` (`TicketService`)
 */
export function createLiveArbioMcpHandlers(
  options: CreateLiveArbioMcpHandlersOptions = {}
): LiveArbioMcpContext {
  const arbioOps =
    options.arbioOps ??
    createArbioOpsStore(
      options.arbioDataDir !== undefined ? { dataDir: options.arbioDataDir } : undefined
    );

  const resolvedTriageConfig: TriagePipelineConfig = {
    ...(options.triageConfig ?? {}),
    ...(options.allowLiveTriage !== undefined ? { allowLiveCalls: options.allowLiveTriage } : {})
  };
  const triage = options.triage ?? createTriagePipeline(resolvedTriageConfig);

  const tickets =
    options.tickets ??
    createTicketService(
      options.ticketDataDir !== undefined ? { dataDir: options.ticketDataDir } : undefined
    );

  const datasetCities = (): string[] => {
    const cities = new Set<string>();
    for (const prop of arbioOps.getDataset().properties) {
      if (prop.layer === 'city') {
        cities.add(prop.city);
      }
    }
    return cities.size > 0 ? [...cities] : ['Berlin', 'Wien'];
  };

  const handlers: ArbioMcpHandlers = {
    async resolveContext(input: ResolveContextInput): Promise<ResolvedUnitContext> {
      const ctx = arbioOps.getUnitContext(input.unitId, input.audience, input.query, input.asOf);
      if (!ctx) {
        throw new ArbioMcpError(
          'UNIT_NOT_FOUND',
          `Unit "${input.unitId}" was not found in Arbio ops dataset`
        );
      }

      if (ctx.audience === 'guest') {
        const guestStay =
          input.reservationId !== undefined
            ? arbioOps.getStayStatus({ reservationId: input.reservationId }, 'guest', input.asOf)
            : null;
        const matchedStay = guestStay && guestStay.unitId === ctx.unitId ? guestStay : null;

        const summary = `${ctx.unitName} (${ctx.propertyName}, ${ctx.buildingName}, ${ctx.city}) — ${ctx.bedrooms} BR, max ${ctx.maxOccupancy} guests; check-in ${ctx.checkInTime}, check-out ${ctx.checkOutTime}.`;

        return {
          ...ctx,
          ...(matchedStay?.reservation ? { reservationId: matchedStay.reservation.reservationId } : {}),
          ...(matchedStay ? { stayStatus: matchedStay } : {}),
          summary,
          sources: buildGuestSources(ctx),
          facts: {
            unitName: ctx.unitName,
            propertyName: ctx.propertyName,
            buildingName: ctx.buildingName,
            address: ctx.address,
            wifi: ctx.wifi,
            accessSteps: ctx.accessSteps,
            houseRules: ctx.houseRules,
            facilities: ctx.facilities,
            equipment: ctx.equipment,
            technicalGuidance: ctx.technicalGuidance,
            nearby: ctx.nearby,
            ...(ctx.cityNotes ? { cityNotes: ctx.cityNotes } : {})
          }
        };
      }

      const staffStay =
        input.reservationId !== undefined
          ? arbioOps.getStayStatus({ reservationId: input.reservationId }, 'staff', input.asOf)
          : null;
      const effectiveReservationId =
        input.reservationId ?? ctx.activeReservation?.resourceId ?? undefined;
      const summary = `${ctx.unitName} (${ctx.propertyName} / ${ctx.buildingName}, ${ctx.city}) — occupancy ${ctx.buildingOccupancy.occupiedUnits}/${ctx.buildingOccupancy.totalUnits}, ${ctx.conflictWarnings.length} conflict(s), ${ctx.unreadEmails.length} unread email(s), ${ctx.openJobs.length} open job(s).`;

      return {
        ...ctx,
        ...(effectiveReservationId ? { reservationId: effectiveReservationId } : {}),
        ...(staffStay ? { stayStatus: staffStay } : {}),
        summary,
        sources: buildStaffSources(ctx),
        facts: {
          unitName: ctx.unitName,
          propertyName: ctx.propertyName,
          buildingName: ctx.buildingName,
          buildingOccupancy: ctx.buildingOccupancy,
          ownerConstraints: ctx.ownerConstraints,
          wifi: ctx.wifi,
          unreadEmailCount: ctx.unreadEmails.length,
          openJobCount: ctx.openJobs.length
        }
      };
    },

    async checkBuildingOccupancy(input: CheckBuildingOccupancyInput): Promise<BuildingOccupancy> {
      const occupancy = arbioOps.getBuildingOccupancy(input.unitId, {
        ...(input.windowFrom !== undefined ? { from: input.windowFrom } : {}),
        ...(input.windowTo !== undefined ? { to: input.windowTo } : {}),
        ...(input.asOf !== undefined ? { asOf: input.asOf } : {})
      });
      if (!occupancy) {
        throw new ArbioMcpError(
          'UNIT_NOT_FOUND',
          `Unit "${input.unitId}" was not found in Arbio ops dataset`
        );
      }
      return occupancy;
    },

    async scanProactiveSignals(input: ScanProactiveSignalsInput): Promise<ProactiveSignal[]> {
      let signals = arbioOps.scanProactiveSignals(input.asOf);

      if (input.unitId !== undefined) {
        const resolvedUnitId = arbioOps.resolveUnitId(input.unitId) ?? input.unitId;
        signals = signals.filter((s) => s.unitId === resolvedUnitId);
      }

      if (input.buildingId !== undefined) {
        signals = signals.filter((s) => s.buildingId === input.buildingId);
      }

      if (input.city !== undefined) {
        const targetCity = normalizeCityName(input.city).toLowerCase();
        signals = signals.filter((s) => {
          const hierarchy = arbioOps.resolveUnitHierarchy(s.unitId);
          return (
            hierarchy !== null &&
            normalizeCityName(hierarchy.city.city).toLowerCase() === targetCity
          );
        });
      }

      if (input.limit !== undefined) {
        signals = signals.slice(0, input.limit);
      }

      return signals;
    },

    async getOncallRoster(input: GetOncallRosterInput): Promise<OncallRosterResult> {
      const evaluatedAt = normalizeIsoTimestamp(input.at, arbioOps.getSnapshotTime());
      const teamsToQuery: readonly Team[] = input.team ? [input.team] : ALL_ROSTER_TEAMS;
      const citiesToQuery: readonly string[] = input.city
        ? [normalizeCityName(input.city)]
        : datasetCities();

      const languageBackupNote = buildLanguageBackupNote(arbioOps, evaluatedAt);
      const members: OncallMember[] = [];
      const seenKeys = new Set<string>();

      for (const team of teamsToQuery) {
        const targetCities = GLOBAL_TEAMS.has(team) ? [citiesToQuery[0] ?? 'Berlin'] : citiesToQuery;
        for (const city of targetCities) {
          const assignee = arbioOps.resolveOnCallAssignee(team, city, evaluatedAt);
          const dedupeKey = `${team}:${assignee.personId ?? assignee.name}:${assignee.city ?? ''}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          const extraNote = team === 'guest-support' ? languageBackupNote : undefined;
          members.push(toOncallMember(assignee, extraNote));
        }
      }

      return {
        evaluatedAt,
        ...(input.team !== undefined ? { team: input.team } : {}),
        ...(input.city !== undefined ? { city: normalizeCityName(input.city) } : {}),
        members
      };
    },

    async triageAndBuildCase(input: TriageAndBuildCaseInput): Promise<CaseIntakePayload> {
      const localTimeIso = normalizeIsoTimestamp(input.localTime, arbioOps.getSnapshotTime());
      const focusQuery = input.summary ?? input.transcript ?? input.messages?.[0]?.text;
      const staffCtx = arbioOps.getUnitContext(input.unitId, 'staff', focusQuery, localTimeIso);
      if (!staffCtx) {
        throw new ArbioMcpError(
          'UNIT_NOT_FOUND',
          `Unit "${input.unitId}" was not found in Arbio ops dataset`
        );
      }

      const channel: CaseChannel = input.channel ?? 'staff';
      const reporter: CaseReporter = input.reporter ?? 'guest';
      const transcript = buildTranscriptTurns(input, reporter);
      if (transcript.length === 0) {
        throw new ArbioMcpError(
          'BAD_REQUEST',
          'At least one of transcript, summary, or messages is required for triage'
        );
      }

      const conversationText = [
        input.summary ?? '',
        input.transcript ?? '',
        ...transcript.map((t) => t.text)
      ]
        .filter(Boolean)
        .join('\n');

      const matchedReservation =
        input.reservationId !== undefined
          ? (arbioOps
              .getDataset()
              .reservations.find((r) => r.resourceId === input.reservationId) ??
            staffCtx.activeReservation)
          : staffCtx.activeReservation;

      const language: CaseLanguage =
        input.language ??
        detectCaseLanguage(conversationText, matchedReservation?.guest.preferredLanguage);

      const effectiveReservationId = input.reservationId ?? matchedReservation?.resourceId;

      let buildingOccupancy = staffCtx.buildingOccupancy;
      if (
        matchedReservation &&
        matchedReservation.resourceId !== staffCtx.activeReservation?.resourceId
      ) {
        const asOfDate = extractDatePart(localTimeIso);
        const from =
          matchedReservation.arrivalDate > asOfDate ? matchedReservation.arrivalDate : asOfDate;
        const recomputed = arbioOps.getBuildingOccupancy(staffCtx.unitId, {
          from,
          to: matchedReservation.departureDate,
          guestCount: matchedReservation.guest.composition.numberOfGuests,
          pets: matchedReservation.guest.composition.pets,
          asOf: localTimeIso
        });
        if (recomputed) {
          buildingOccupancy = recomputed;
        }
      }

      const estimatedCostEur = extractEstimatedCostEur(staffCtx.emails, conversationText);
      const ownerFields = buildPrimaryOwnerFields(staffCtx.ownerConstraints);
      const onCallByTeam = buildOnCallByTeam(arbioOps, staffCtx.city, localTimeIso);

      const staffNotes: string[] = [];
      if (staffCtx.operationalNotes.property) {
        staffNotes.push(`Property note: ${staffCtx.operationalNotes.property}`);
      }
      if (staffCtx.operationalNotes.unit) {
        staffNotes.push(`Unit note: ${staffCtx.operationalNotes.unit}`);
      }
      for (const constraint of staffCtx.ownerConstraints) {
        staffNotes.push(`Owner constraint: ${constraint.summary}`);
      }
      for (const email of staffCtx.unreadEmails.slice(0, 3)) {
        staffNotes.push(`Unread email (${email.from.name}): ${email.subject}`);
      }
      for (const lock of staffCtx.smartLocks) {
        if (lock.batteryLevel !== null && lock.batteryLevel <= 15) {
          staffNotes.push(`Smart lock "${lock.name}" battery at ${lock.batteryLevel}%`);
        }
      }
      const languageSpeakers = arbioOps.findLanguageSpeakers(language, localTimeIso);
      if (languageSpeakers.length > 0 && language !== 'en' && language !== 'de') {
        const lead = languageSpeakers[0]!;
        staffNotes.push(
          `Language specialist (${language.toUpperCase()}): ${lead.name} (${lead.team}, ${lead.shiftStatus})`
        );
      }

      const evidenceRefs: string[] = [
        staffCtx.unitId,
        ...(effectiveReservationId ? [effectiveReservationId] : []),
        ...staffCtx.emails.slice(0, 5).map((e) => e.id),
        ...staffCtx.openJobs.slice(0, 5).map((j) => `job-${j.jobId}`),
        ...staffCtx.conflictWarnings.slice(0, 5).map((c) => c.id)
      ];

      const staySummary = matchedReservation
        ? `${matchedReservation.guest.composition.numberOfGuests} guest(s), ${matchedReservation.arrivalDate}..${matchedReservation.departureDate} (${matchedReservation.lifecycleState})`
        : undefined;

      const triageContext: TriageContext = {
        buildingOccupancy,
        conflictWarnings: staffCtx.conflictWarnings,
        ...ownerFields,
        ...(estimatedCostEur !== undefined ? { estimatedCostEur } : {}),
        onCallByTeam,
        ...(input.situationId ? { situationId: input.situationId } : {}),
        propertyName: staffCtx.propertyName,
        buildingName: staffCtx.buildingName,
        ...(staySummary ? { staySummary } : {}),
        ...(matchedReservation
          ? {
              stayCheckOutIso: formatStayIso(
                matchedReservation.departureDate,
                matchedReservation.checkOutTime,
                '11:00'
              )
            }
          : {}),
        ...(staffCtx.nextReservation
          ? {
              nextCheckInIso: formatStayIso(
                staffCtx.nextReservation.arrivalDate,
                staffCtx.nextReservation.checkInTime,
                '15:00'
              )
            }
          : {}),
        sourceSummary: `${staffCtx.unitName} (${staffCtx.propertyName}, ${staffCtx.city}); ${buildingOccupancy.reason}`,
        ...(staffNotes.length > 0 ? { staffNotes } : {}),
        evidenceRefs
      };

      const pipelineInput: TriagePipelineInput = {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        unitId: staffCtx.unitId,
        ...(effectiveReservationId ? { reservationId: effectiveReservationId } : {}),
        city: staffCtx.city,
        language,
        channel,
        reporter,
        transcript,
        ...(input.attemptedSteps ? { attemptedSteps: input.attemptedSteps } : {}),
        localTimeIso,
        context: triageContext
      };

      return triage.run(pipelineInput);
    },

    async submitCase(input: CaseIntakePayload): Promise<SubmitCaseResult> {
      try {
        const result = tickets.ingestCase(input);
        return {
          ticket: result.ticket,
          created: result.created,
          deduplicated: result.deduplicated
        };
      } catch (error) {
        wrapTicketError(error);
      }
    },

    async listGuestTicketViews(input: ListGuestTicketsInput): Promise<GuestTicketStatusView[]> {
      const resolvedUnitId =
        input.unitId !== undefined ? (arbioOps.resolveUnitId(input.unitId) ?? input.unitId) : undefined;
      const views = tickets.getGuestTicketViews({
        ...(resolvedUnitId !== undefined ? { unitId: resolvedUnitId } : {}),
        ...(input.reservationId !== undefined ? { reservationId: input.reservationId } : {})
      });
      return input.limit !== undefined ? views.slice(0, input.limit) : views;
    },

    async listStaffTickets(input: ListStaffTicketsInput): Promise<ParentTicket[]> {
      const resolvedUnitId =
        input.unitId !== undefined ? (arbioOps.resolveUnitId(input.unitId) ?? input.unitId) : undefined;
      const list = tickets.listTickets({
        ...(resolvedUnitId !== undefined ? { unitId: resolvedUnitId } : {}),
        ...(input.reservationId !== undefined ? { reservationId: input.reservationId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.urgency !== undefined ? { urgency: input.urgency } : {}),
        ...(input.team === 'guest-support' ? { team: 'guest-support' } : {}),
        ...(input.team !== undefined && input.team !== 'guest-support'
          ? { subTicketTeam: input.team }
          : {})
      });
      return input.limit !== undefined ? list.slice(0, input.limit) : list;
    },

    async proposeKbUpdate(input: ProposeKbUpdateInput): Promise<KbUpdateDraft> {
      try {
        const targetLayer =
          input.targetLayer ??
          (input.scope !== undefined ? inferTargetLayerFromScope(input.scope) : undefined);
        const rationale = input.requestedBy
          ? `${input.rationale} (requested by ${input.requestedBy})`.slice(0, 500)
          : input.rationale;

        return await tickets.createKbDraft(input.ticketId, {
          title: input.title,
          proposedContent: input.proposedContent,
          ...(targetLayer !== undefined ? { targetLayer } : {}),
          rationale
        });
      } catch (error) {
        wrapTicketError(error);
      }
    },

    async listUnits(): Promise<UnitResourceEntry[]> {
      return arbioOps.listUnitsSummary().map((unit) => ({
        unitId: unit.unitId,
        name: unit.name,
        description: `${unit.propertyName} (${unit.buildingName}, ${unit.city}) — max ${unit.maxOccupancy} guests`
      }));
    }
  };

  return {
    handlers,
    arbioOps,
    triage,
    tickets
  };
}
