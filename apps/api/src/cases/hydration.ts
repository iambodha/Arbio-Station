import {
  type AiState,
  type CaseWorkspace,
  type Case as ContractCase,
  type Conversation,
  ConversationChannelSchema,
  type ConversationId,
  ConversationIdSchema,
  ConversationSchema,
  type ConversationTurn,
  ConversationTurnSchema,
  canTransition,
  GuestIdSchema,
  GuestSchema,
  hasScopes,
  isTerminalCaseState,
  LanguageTagSchema,
  type OperationsRow,
  type Problem,
  PropertySchema,
  type RequestContext,
  ReservationSchema,
  type StayStageSchema,
  type TenantId,
  TimeZoneSchema,
  TurnIdSchema,
  UnitSchema,
} from '@arbio-station/contracts';
import {
  type ArbioDataSource,
  type OperationsSnapshot,
  redactText,
  STAFF_DIRECTORY,
} from '@arbio-station/tickets';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { z } from 'zod';
import { agentRuns } from '../agent/schema.js';
import {
  conversationCases,
  conversationSessions,
  conversationTurnReceipts,
} from '../conversations/schema.js';
import { conversationIdOf, guestIdOf, turnIdOf } from '../data/import/ids.js';
import type { Db } from '../db/client.js';
import {
  conversations as evidenceConversations,
  conversationTurns as evidenceTurns,
  guests,
  properties,
  reservations,
  units,
} from '../db/evidence-schema.js';
import { operationsRowOf, type RowEnrichment } from './projections.js';

type StayStage = z.infer<typeof StayStageSchema>;

const RESERVATION_STATUS: Readonly<Record<string, z.infer<typeof ReservationSchema>['status']>> = {
  booked: 'confirmed',
  pre_checkin: 'confirmed',
  confirmed: 'confirmed',
  during_stay: 'checked_in',
  post_checkout: 'checked_out',
  completed: 'checked_out',
  cancelled: 'cancelled',
  expired: 'cancelled',
  no_show: 'no_show',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const stayStageOf = (
  arrivalDate: string,
  departureDate: string,
  checkOutAt: Date,
  timeZone: string,
  nowIso: string,
): StayStage => {
  const now = new Date(nowIso);
  let localDate: string;
  try {
    localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    localDate = nowIso.slice(0, 10);
  }
  if (localDate < arrivalDate) return 'pre_arrival';
  if (localDate === arrivalDate) return 'arrival_day';
  if (localDate > departureDate || now.getTime() >= checkOutAt.getTime()) return 'post_stay';
  if (localDate === departureDate) return 'departure_day';
  return 'in_stay';
};

export const stayLabelOf = (arrivalDate: string, departureDate: string): string => {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const start = new Date(`${arrivalDate}T00:00:00.000Z`);
  const end = new Date(`${departureDate}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${arrivalDate} – ${departureDate}`;
  }
  return `${fmt.format(start)} – ${fmt.format(end)}`;
};

export const staffDisplayNameOf = (staffId: string): string =>
  STAFF_DIRECTORY.find((m) => m.staffId === staffId)?.name ?? staffId;

export const allowedCommandsOf = (
  ctx: RequestContext,
  c: ContractCase,
): NonNullable<CaseWorkspace['allowedCommands']> => {
  if (isTerminalCaseState(c.state) || ctx.actor.kind !== 'staff') return [];
  const actor = ctx.actor;
  const elevated = actor.roles.some((r) => ['senior', 'manager', 'admin'].includes(r));
  const lead = elevated || (actor.team === c.owner.team && actor.roles.includes('lead'));
  const onTeam = elevated || actor.team === c.owner.team;
  const isAssignee = c.owner.assigneeStaffId === actor.staffId;
  const out: NonNullable<CaseWorkspace['allowedCommands']> = [];
  if (hasScopes(ctx, ['cases:write'])) {
    if (
      onTeam &&
      c.pendingHandover === null &&
      (c.owner.assigneeStaffId === null || (c.owner.assigneeStaffId !== actor.staffId && lead))
    ) {
      out.push('claim');
    }
    if (c.owner.assigneeStaffId !== null && (isAssignee || lead)) {
      out.push('release');
    }
    if (onTeam || isAssignee) {
      out.push(c.agentMode === 'paused' ? 'handBack' : 'takeOver');
    }
  }
  if (
    hasScopes(ctx, ['cases:escalate']) &&
    (onTeam || isAssignee) &&
    canTransition(c.state, 'needs_human')
  ) {
    out.push('escalate');
  }
  return out;
};

const deriveAiState = (
  s: OperationsSnapshot,
  runInfo?: { readonly hasActive: boolean; readonly degraded: boolean },
): AiState => {
  const c = s.case;
  if (c.agentMode === 'paused') return 'paused_by_human';
  if (
    s.actions.some((a) => a.state === 'awaiting_approval') ||
    s.approvals.some((a) => a.status === 'pending')
  ) {
    return 'awaiting_approval';
  }
  if (c.state === 'needs_human') return 'needs_human';
  if (c.state === 'executing') return 'waiting_on_tool';
  if (runInfo?.hasActive || c.state === 'investigating') return 'working';
  if (runInfo?.degraded) return 'degraded';
  return 'idle';
};

export const hydrateOperationsRows = async (
  db: Db,
  pack: ArbioDataSource | undefined,
  tenantId: string,
  snapshots: readonly OperationsSnapshot[],
  nowIso: string,
): Promise<{ readonly snapshot: OperationsSnapshot; readonly row: OperationsRow }[]> => {
  if (snapshots.length === 0) return [];
  const caseIds = snapshots.map((s) => s.case.id);
  const unitIds = [
    ...new Set(
      snapshots
        .flatMap((s) => [s.case.scope.unitIds[0], s.problems[0]?.unitId])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];
  const reservationIds = [
    ...new Set(
      snapshots
        .flatMap((s) => [s.case.scope.reservationIds[0], s.problems[0]?.reservationId])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];

  const [dbUnits, dbReservations, dbRuns, dbConvLinks, dbEvidenceConvs] = await Promise.all([
    unitIds.length > 0
      ? db
          .select({
            id: units.id,
            name: units.name,
            propertyId: units.propertyId,
            buildingId: units.buildingId,
          })
          .from(units)
          .where(and(eq(units.tenantId, tenantId), inArray(units.id, unitIds)))
      : Promise.resolve([]),
    reservationIds.length > 0
      ? db
          .select()
          .from(reservations)
          .where(and(eq(reservations.tenantId, tenantId), inArray(reservations.id, reservationIds)))
      : Promise.resolve([]),
    db
      .select({ caseId: agentRuns.caseId, run: agentRuns.run })
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), inArray(agentRuns.caseId, caseIds)))
      .orderBy(asc(agentRuns.createdAt), asc(agentRuns.runId)),
    db
      .select({
        caseId: conversationCases.caseId,
        conversationId: conversationCases.conversationId,
      })
      .from(conversationCases)
      .where(
        and(eq(conversationCases.tenantId, tenantId), inArray(conversationCases.caseId, caseIds)),
      )
      .orderBy(asc(conversationCases.linkedAt)),
    reservationIds.length > 0
      ? db
          .select({
            id: evidenceConversations.id,
            channel: evidenceConversations.channel,
            reservationId: evidenceConversations.reservationId,
          })
          .from(evidenceConversations)
          .where(
            and(
              eq(evidenceConversations.tenantId, tenantId),
              inArray(evidenceConversations.reservationId, reservationIds),
            ),
          )
          .orderBy(asc(evidenceConversations.ordinal))
      : Promise.resolve([]),
  ]);

  const extraUnitIds = dbReservations
    .map((r) => r.unitId)
    .filter((id) => !dbUnits.some((u) => u.id === id));
  const extraUnits =
    extraUnitIds.length > 0
      ? await db
          .select({
            id: units.id,
            name: units.name,
            propertyId: units.propertyId,
            buildingId: units.buildingId,
          })
          .from(units)
          .where(and(eq(units.tenantId, tenantId), inArray(units.id, [...new Set(extraUnitIds)])))
      : [];
  const unitMap = new Map([...dbUnits, ...extraUnits].map((u) => [u.id, u]));

  const propertyIds = [
    ...new Set(
      [
        ...snapshots.flatMap((s) => [
          s.case.scope.propertyId,
          s.case.scope.buildingId,
          s.problems[0]?.propertyId,
        ]),
        ...[...unitMap.values()].flatMap((u) => [u.propertyId, u.buildingId]),
      ].filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];
  const guestIds = [
    ...new Set(
      dbReservations
        .map((r) => r.guestId)
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    ),
  ];
  const linkedConvIds = [
    ...new Set([
      ...snapshots.flatMap((s) => s.case.conversationIds),
      ...dbConvLinks.map((l) => l.conversationId),
    ]),
  ];

  const [dbProps, dbGuests, dbLinkedConvs] = await Promise.all([
    propertyIds.length > 0
      ? db
          .select({ id: properties.id, name: properties.name })
          .from(properties)
          .where(and(eq(properties.tenantId, tenantId), inArray(properties.id, propertyIds)))
      : Promise.resolve([]),
    guestIds.length > 0
      ? db
          .select({
            id: guests.id,
            fullName: guests.fullName,
            firstName: guests.firstName,
            lastName: guests.lastName,
          })
          .from(guests)
          .where(and(eq(guests.tenantId, tenantId), inArray(guests.id, guestIds)))
      : Promise.resolve([]),
    linkedConvIds.length > 0
      ? db
          .select({ id: evidenceConversations.id, channel: evidenceConversations.channel })
          .from(evidenceConversations)
          .where(
            and(
              eq(evidenceConversations.tenantId, tenantId),
              inArray(evidenceConversations.id, linkedConvIds),
            ),
          )
      : Promise.resolve([]),
  ]);

  const propMap = new Map(dbProps.map((p) => [p.id, p.name]));
  const resMap = new Map(dbReservations.map((r) => [r.id, r]));
  const guestMap = new Map(dbGuests.map((g) => [g.id, g]));
  const convChannelMap = new Map<string, z.infer<typeof ConversationChannelSchema>>();
  for (const c of [...dbLinkedConvs, ...dbEvidenceConvs]) {
    if (c.channel === 'staff_copilot') continue;
    const parsed = ConversationChannelSchema.safeParse(c.channel);
    if (parsed.success) convChannelMap.set(c.id, parsed.data);
  }
  const firstResChannel = new Map<string, z.infer<typeof ConversationChannelSchema>>();
  for (const c of dbEvidenceConvs) {
    if (!c.reservationId || c.channel === 'staff_copilot' || firstResChannel.has(c.reservationId))
      continue;
    const parsed = ConversationChannelSchema.safeParse(c.channel);
    if (parsed.success) firstResChannel.set(c.reservationId, parsed.data);
  }
  const caseConvMap = new Map<string, string[]>();
  for (const l of dbConvLinks) {
    const arr = caseConvMap.get(l.caseId) ?? [];
    arr.push(l.conversationId);
    caseConvMap.set(l.caseId, arr);
  }

  const runByCase = new Map<
    string,
    { confidence: number | null; hasActive: boolean; degraded: boolean }
  >();
  for (const { caseId, run } of dbRuns) {
    if (!caseId || run.trigger.kind === 'copilot_message') continue;
    const prev = runByCase.get(caseId) ?? { confidence: null, hasActive: false, degraded: false };
    const hasActive = prev.hasActive || run.status === 'running' || run.status === 'queued';
    const confidence =
      run.status === 'completed' && run.outcome.plan
        ? run.outcome.plan.confidence
        : prev.confidence;
    const degraded = run.status === 'completed' ? run.degraded : prev.degraded;
    runByCase.set(caseId, { confidence, hasActive, degraded });
  }

  return snapshots.map((s) => {
    const c = s.case;
    const resId = c.scope.reservationIds[0] ?? s.problems[0]?.reservationId ?? null;
    const dbRes = resId ? resMap.get(resId) : undefined;
    const packRes = !dbRes && resId ? pack?.reservation?.(resId) : undefined;
    const unitId =
      c.scope.unitIds[0] ??
      s.problems[0]?.unitId ??
      dbRes?.unitId ??
      packRes?.unitResourceId ??
      null;
    const dbUnit = unitId ? unitMap.get(unitId) : undefined;
    const packUnit = !dbUnit && unitId ? pack?.unit?.(unitId) : undefined;
    const propId =
      c.scope.propertyId ??
      s.problems[0]?.propertyId ??
      dbUnit?.propertyId ??
      (unitId ? pack?.propertyIdOf?.(unitId) : undefined) ??
      null;
    const propName = propId
      ? (propMap.get(propId) ?? pack?.layer?.(propId)?.profile?.name ?? propId).slice(0, 200)
      : null;
    const unitName = unitId
      ? (dbUnit?.name ?? packUnit?.profile?.name ?? unitId).slice(0, 200)
      : null;

    let guest: OperationsRow['guest'] = null;
    if (resId && dbRes) {
      const g = dbRes.guestId ? guestMap.get(dbRes.guestId) : undefined;
      const piiName = typeof dbRes.guestPii?.fullName === 'string' ? dbRes.guestPii.fullName : null;
      const displayName = (
        g?.fullName ||
        [g?.firstName, g?.lastName].filter(Boolean).join(' ') ||
        piiName ||
        'Guest'
      ).slice(0, 200);
      guest = {
        reservationId: resId,
        displayName,
        stayLabel: stayLabelOf(dbRes.arrivalDate, dbRes.departureDate).slice(0, 100),
        stage: stayStageOf(
          dbRes.arrivalDate,
          dbRes.departureDate,
          dbRes.checkOutAt,
          dbRes.timeZone,
          nowIso,
        ),
      };
    } else if (resId && packRes?.guest) {
      const times = pack?.reservationTimes?.(packRes);
      const tz = (unitId ? pack?.resolveUnit?.(unitId)?.timeZone : undefined) ?? 'Europe/Berlin';
      guest = {
        reservationId: resId,
        displayName: (packRes.guest.fullName || 'Guest').slice(0, 200),
        stayLabel: stayLabelOf(packRes.arrivalDate, packRes.departureDate).slice(0, 100),
        stage: stayStageOf(
          packRes.arrivalDate,
          packRes.departureDate,
          times?.checkOutAt ?? new Date(`${packRes.departureDate}T11:00:00.000Z`),
          tz,
          nowIso,
        ),
      };
    }

    const primaryConvId = c.conversationIds[0] ?? caseConvMap.get(c.id)?.[0] ?? null;
    const channel =
      (primaryConvId ? convChannelMap.get(primaryConvId) : undefined) ??
      (resId ? firstResChannel.get(resId) : undefined) ??
      null;
    const runInfo = runByCase.get(c.id);
    const enrichment: RowEnrichment = {
      property: propId && propName ? { id: propId, name: propName } : null,
      unit: unitId && unitName ? { id: unitId, name: unitName } : null,
      guest,
      assigneeDisplayName: c.owner.assigneeStaffId
        ? staffDisplayNameOf(c.owner.assigneeStaffId).slice(0, 200)
        : null,
      aiState: deriveAiState(s, runInfo),
      confidence: runInfo?.confidence ?? null,
      channel,
    };
    return { snapshot: s, row: operationsRowOf(s, enrichment) };
  });
};

export const hydrateWorkspaceStay = async (
  db: Db,
  pack: ArbioDataSource | undefined,
  tenantId: TenantId,
  c: ContractCase,
  problems: readonly Problem[],
  nowIso: string,
): Promise<CaseWorkspace['stay']> => {
  let reservationId =
    c.scope.reservationIds[0] ?? problems.find((p) => p.reservationId)?.reservationId ?? null;
  const fallbackUnitId = c.scope.unitIds[0] ?? problems.find((p) => p.unitId)?.unitId ?? null;

  if (!reservationId && fallbackUnitId) {
    const now = new Date(nowIso);
    const dbUnitRes = await db
      .select()
      .from(reservations)
      .where(and(eq(reservations.tenantId, tenantId), eq(reservations.unitId, fallbackUnitId)))
      .orderBy(asc(reservations.checkInAt));
    const activeDb = dbUnitRes.find(
      (r) =>
        !['cancelled', 'expired', 'no_show'].includes(r.lifecycleState) &&
        r.checkInAt.getTime() <= now.getTime() + 86_400_000 &&
        r.checkOutAt.getTime() > now.getTime(),
    );
    if (activeDb) {
      reservationId = activeDb.id;
    } else if (typeof pack?.activeAndUpcoming === 'function') {
      const stays = pack.activeAndUpcoming(
        { unitId: fallbackUnitId },
        now,
        new Date(now.getTime() + 86_400_000),
      );
      reservationId =
        stays.find((s) => s.relation === 'in_stay')?.reservation.resourceId ??
        stays[0]?.reservation.resourceId ??
        null;
    }
  }

  if (!reservationId) return null;

  const [r] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.tenantId, tenantId), eq(reservations.id, reservationId)))
    .limit(1);

  if (r) {
    const [u] = await db
      .select()
      .from(units)
      .where(and(eq(units.tenantId, tenantId), eq(units.id, r.unitId)))
      .limit(1);
    const propId = u?.propertyId ?? c.scope.propertyId;
    const [p] = propId
      ? await db
          .select()
          .from(properties)
          .where(and(eq(properties.tenantId, tenantId), eq(properties.id, propId)))
          .limit(1)
      : [];
    const [g] = r.guestId
      ? await db
          .select()
          .from(guests)
          .where(and(eq(guests.tenantId, tenantId), eq(guests.id, r.guestId)))
          .limit(1)
      : [];

    const unit = u
      ? UnitSchema.parse({
          id: u.id,
          tenantId,
          propertyId: u.propertyId,
          buildingId: u.buildingId,
          name: u.name.slice(0, 200),
          unitType: u.unitType.slice(0, 64),
          locationInBuilding: u.locationInBuilding?.slice(0, 200) ?? null,
          maxOccupancy: u.maxOccupancy,
          bedrooms: u.bedrooms,
          timeZone: u.timeZone,
        })
      : null;

    const property = p
      ? PropertySchema.parse({
          id: p.id,
          tenantId,
          layer: p.layer,
          parentId: p.parentId,
          name: p.name.slice(0, 200),
          address:
            p.fullAddress && p.cityName && p.countryCode && /^[A-Z]{2}$/.test(p.countryCode)
              ? {
                  line1: p.fullAddress.slice(0, 200),
                  postalCode: p.zipCode?.slice(0, 20) ?? null,
                  city: p.cityName.slice(0, 100),
                  country: p.countryCode,
                }
              : null,
          timeZone: p.timeZone,
          updatedAt: null,
        })
      : null;

    const parsedGuestId = GuestIdSchema.safeParse(g?.id ?? r.guestId);
    const piiFullName = typeof r.guestPii?.fullName === 'string' ? r.guestPii.fullName : null;
    const guest = parsedGuestId.success
      ? GuestSchema.parse({
          id: parsedGuestId.data,
          tenantId,
          fullName:
            (
              g?.fullName ??
              ([g?.firstName, g?.lastName].filter(Boolean).join(' ') || piiFullName)
            )?.slice(0, 200) ?? null,
          preferredLanguage:
            LanguageTagSchema.safeParse(g?.preferredLanguage ?? r.language).data ?? null,
          email: g?.email?.slice(0, 320) ?? null,
          phone: g?.phone?.slice(0, 40) ?? null,
          createdAt: (g?.createdAt ?? r.createdAt).toISOString(),
          updatedAt: (g?.updatedAt ?? r.createdAt).toISOString(),
        })
      : null;

    const reservation = ReservationSchema.parse({
      id: r.id,
      tenantId,
      guestId: parsedGuestId.data ?? null,
      unitId: r.unitId,
      propertyId: u?.propertyId ?? propId ?? 'prp-000000000000',
      buildingId: u?.buildingId ?? c.scope.buildingId ?? null,
      status: RESERVATION_STATUS[r.lifecycleState] ?? 'confirmed',
      checkIn: { date: r.arrivalDate, time: r.checkInTime, at: r.checkInAt.toISOString() },
      checkOut: { date: r.departureDate, time: r.checkOutTime, at: r.checkOutAt.toISOString() },
      timeZone: TimeZoneSchema.safeParse(r.timeZone).data ?? 'Europe/Berlin',
      channel: (r.channelName || 'direct').slice(0, 64),
      bookingReference: r.channelReservationId?.slice(0, 100) ?? null,
      party: { adults: r.adults, children: r.children, infants: r.infants },
      language: LanguageTagSchema.safeParse(r.language).data ?? null,
      updatedAt: r.createdAt.toISOString(),
    });

    return { reservation, guest, unit, property };
  }

  const packRes = pack?.reservation?.(reservationId);
  if (!packRes?.guest) return null;
  const resolved = pack?.resolveUnit?.(packRes.unitResourceId);
  const times = pack?.reservationTimes?.(packRes);
  const tz = TimeZoneSchema.safeParse(resolved?.timeZone).data ?? 'Europe/Berlin';
  const checkInAt =
    times?.checkInAt.toISOString() ?? `${packRes.arrivalDate}T${packRes.checkInTime}:00.000Z`;
  const checkOutAt =
    times?.checkOutAt.toISOString() ?? `${packRes.departureDate}T${packRes.checkOutTime}:00.000Z`;
  const guestId = guestIdOf(tenantId, reservationId) as z.infer<typeof GuestIdSchema>;
  const propId =
    resolved?.property.resourceId ??
    pack?.propertyIdOf?.(packRes.unitResourceId) ??
    c.scope.propertyId ??
    'prp-000000000000';
  const buildingId =
    resolved?.building.resourceId ??
    pack?.buildingIdOf?.(packRes.unitResourceId) ??
    c.scope.buildingId ??
    null;

  const reservation = ReservationSchema.parse({
    id: packRes.resourceId,
    tenantId,
    guestId,
    unitId: packRes.unitResourceId,
    propertyId: propId,
    buildingId,
    status: RESERVATION_STATUS[packRes.lifecycleState] ?? 'confirmed',
    checkIn: { date: packRes.arrivalDate, time: packRes.checkInTime, at: checkInAt },
    checkOut: { date: packRes.departureDate, time: packRes.checkOutTime, at: checkOutAt },
    timeZone: tz,
    channel: (packRes.channelName || 'direct').slice(0, 64),
    bookingReference: null,
    party: {
      adults: packRes.guest.composition.adults,
      children: packRes.guest.composition.children,
      infants: packRes.guest.composition.infants,
    },
    language: LanguageTagSchema.safeParse(packRes.guest.preferredLanguage).data ?? null,
    updatedAt: new Date(packRes.reservationCreatedAt).toISOString(),
  });

  const createdIso = new Date(packRes.reservationCreatedAt).toISOString();
  const guest = GuestSchema.parse({
    id: guestId,
    tenantId,
    fullName: packRes.guest.fullName.slice(0, 200),
    preferredLanguage: LanguageTagSchema.safeParse(packRes.guest.preferredLanguage).data ?? null,
    email: null,
    phone: null,
    createdAt: createdIso,
    updatedAt: createdIso,
  });

  const unit = resolved
    ? UnitSchema.parse({
        id: resolved.unit.resourceId,
        tenantId,
        propertyId: resolved.property.resourceId,
        buildingId: resolved.building.resourceId,
        name: resolved.name.slice(0, 200),
        unitType: resolved.unit.profile.unitType.slice(0, 64),
        locationInBuilding: resolved.unit.profile.locationInBuilding?.slice(0, 200) ?? null,
        maxOccupancy: resolved.unit.maxOccupancy,
        bedrooms: resolved.unit.bedrooms,
        timeZone: tz,
      })
    : null;

  const property = resolved
    ? PropertySchema.parse({
        id: resolved.property.resourceId,
        tenantId,
        layer: resolved.property.layer,
        parentId: resolved.property.parent,
        name: (resolved.property.profile?.name ?? resolved.property.idReference).slice(0, 200),
        address: null,
        timeZone: tz,
        updatedAt: null,
      })
    : null;

  return { reservation, guest, unit, property };
};

export const loadCaseConversationsAndTurns = async (
  db: Db,
  pack: ArbioDataSource | undefined,
  tenantId: TenantId,
  c: ContractCase,
  liveTranscript?: {
    readonly conversations: readonly Conversation[];
    readonly turns: readonly ConversationTurn[];
  },
): Promise<{
  readonly conversations: Conversation[];
  readonly turns: ConversationTurn[];
  readonly conversationIds: ConversationId[];
}> => {
  const convById = new Map<string, Conversation>();
  const turnByKey = new Map<string, ConversationTurn>();

  for (const conv of liveTranscript?.conversations ?? []) {
    if (conv.channel !== 'staff_copilot') convById.set(conv.id, conv);
  }
  for (const t of liveTranscript?.turns ?? []) {
    if (convById.has(t.conversationId) && t.supersededByRevision === null) {
      turnByKey.set(`${t.conversationId}:${t.id}`, t);
    }
  }

  const resIds = [...c.scope.reservationIds];
  const linkedRows = await db
    .select({ id: conversationCases.conversationId })
    .from(conversationCases)
    .where(and(eq(conversationCases.tenantId, tenantId), eq(conversationCases.caseId, c.id)));
  const wantedConvIds = [...new Set([...c.conversationIds, ...linkedRows.map((r) => r.id)])];

  const fallbackResIds = wantedConvIds.length === 0 && convById.size === 0 ? resIds : [];

  if (wantedConvIds.length > 0 || fallbackResIds.length > 0) {
    const sessionConds = [
      ...(wantedConvIds.length > 0
        ? [inArray(conversationSessions.conversationId, wantedConvIds)]
        : []),
      ...(fallbackResIds.length > 0
        ? [inArray(conversationSessions.reservationId, fallbackResIds)]
        : []),
    ];
    const sessions =
      sessionConds.length > 0
        ? await db
            .select({ conversation: conversationSessions.conversation })
            .from(conversationSessions)
            .where(and(eq(conversationSessions.tenantId, tenantId), or(...sessionConds)))
        : [];
    const sessionIds: string[] = [];
    for (const s of sessions) {
      if (s.conversation.channel === 'staff_copilot') continue;
      sessionIds.push(s.conversation.id);
      if (!convById.has(s.conversation.id)) convById.set(s.conversation.id, s.conversation);
    }
    if (sessionIds.length > 0) {
      const receipts = await db
        .select({ turn: conversationTurnReceipts.turn })
        .from(conversationTurnReceipts)
        .where(
          and(
            eq(conversationTurnReceipts.tenantId, tenantId),
            inArray(conversationTurnReceipts.conversationId, sessionIds),
          ),
        )
        .orderBy(asc(conversationTurnReceipts.acceptedAt), asc(conversationTurnReceipts.revision));
      for (const { turn } of receipts) {
        if (turn.supersededByRevision === null) {
          turnByKey.set(`${turn.conversationId}:${turn.id}`, turn);
        } else {
          turnByKey.delete(`${turn.conversationId}:${turn.id}`);
        }
      }
    }

    const evFallbackResIds = wantedConvIds.length === 0 && convById.size === 0 ? resIds : [];
    const evConds = [
      ...(wantedConvIds.length > 0 ? [inArray(evidenceConversations.id, wantedConvIds)] : []),
      ...(evFallbackResIds.length > 0
        ? [inArray(evidenceConversations.reservationId, evFallbackResIds)]
        : []),
    ];
    const evConvs =
      evConds.length > 0
        ? await db
            .select()
            .from(evidenceConversations)
            .where(and(eq(evidenceConversations.tenantId, tenantId), or(...evConds)))
            .orderBy(asc(evidenceConversations.ordinal))
        : [];
    const evConvIds: string[] = [];
    for (const row of evConvs) {
      if (row.channel === 'staff_copilot') continue;
      if (!ConversationIdSchema.safeParse(row.id).success) continue;
      evConvIds.push(row.id);
      if (!convById.has(row.id)) {
        const startedAt = (row.startedAt ?? row.lastTurnAt ?? row.createdAt).toISOString();
        const lastTurnAt = row.lastTurnAt ? row.lastTurnAt.toISOString() : null;
        const parsed = ConversationSchema.safeParse({
          id: row.id,
          tenantId,
          channel: row.channel,
          status: row.status === 'active' || row.status === 'handed_off' ? row.status : 'ended',
          scope: {
            verification: row.reservationId ? 'verified' : 'unverified',
            guestVerification: row.reservationId ? 'booking_reference' : null,
            reservationId: row.reservationId,
            unitId: row.unitId ?? c.scope.unitIds[0] ?? null,
            propertyId: c.scope.propertyId,
            guestId: GuestIdSchema.safeParse(row.guestId).data ?? null,
            caseId: null,
            expiresAt: null,
          },
          language: LanguageTagSchema.safeParse(row.language).data ?? null,
          provider: row.channelDetail
            ? { name: row.channelDetail.slice(0, 64), sessionRef: row.id }
            : null,
          startedBy: {
            kind: 'guest',
            id: row.guestId ?? row.reservationId ?? 'guest',
            displayName: null,
          },
          startedAt,
          lastTurnAt,
          endedAt: row.status === 'active' ? null : (lastTurnAt ?? startedAt),
          endReason: row.status === 'active' ? null : 'completed',
          caseIds: [c.id],
          turnCount: 0,
        });
        if (parsed.success) convById.set(row.id, parsed.data);
      }
    }

    if (evConvIds.length > 0) {
      const evTurnRows = await db
        .select()
        .from(evidenceTurns)
        .where(
          and(
            eq(evidenceTurns.tenantId, tenantId),
            inArray(evidenceTurns.conversationId, evConvIds),
          ),
        )
        .orderBy(
          asc(evidenceTurns.observedAt),
          asc(evidenceTurns.ordinal),
          asc(evidenceTurns.revision),
        );
      for (const row of evTurnRows) {
        const key = `${row.conversationId}:${row.id}`;
        if (turnByKey.has(key)) continue;
        if (!TurnIdSchema.safeParse(row.id).success) continue;
        const text = row.textOriginal.trim();
        if (!text) continue;
        const conv = convById.get(row.conversationId);
        if (!conv) continue;
        const speakerRef =
          row.speaker === 'guest'
            ? {
                kind: 'guest' as const,
                id: conv.scope.guestId ?? conv.scope.reservationId ?? 'guest',
                displayName: row.speakerName?.slice(0, 200) ?? null,
              }
            : row.speaker === 'staff'
              ? {
                  kind: 'staff' as const,
                  id: row.speakerName?.slice(0, 100) ?? 'staff',
                  displayName: row.speakerName?.slice(0, 200) ?? null,
                }
              : {
                  kind: 'system' as const,
                  id: 'station',
                  displayName: row.speakerName?.slice(0, 200) ?? 'Station',
                };
        const parsedTurn = ConversationTurnSchema.safeParse({
          id: row.id,
          conversationId: row.conversationId,
          revision: row.revision,
          speaker: row.speaker,
          speakerRef,
          text: {
            original: row.textOriginal.slice(0, 8000),
            language: LanguageTagSchema.safeParse(row.language).data ?? null,
            translation: null,
          },
          final: row.final,
          signal: null,
          about: { caseId: null, problemId: null },
          observedAt: row.observedAt.toISOString(),
          acceptedAt: row.acceptedAt.toISOString(),
          audio: null,
          asr: null,
          supersedesRevision: null,
          supersededByRevision: null,
          attachmentIds: [],
        });
        if (parsedTurn.success) turnByKey.set(key, parsedTurn.data);
      }
    }
  }

  if (convById.size === 0 && typeof pack?.conversationsForReservation === 'function') {
    for (const resId of resIds) {
      for (const pc of pack.conversationsForReservation(resId)) {
        if (!UUID_RE.test(pc.id)) continue;
        const convId = conversationIdOf(pc.id) as ConversationId;
        const channel =
          ConversationChannelSchema.safeParse(
            pc.type === 'whatsapp'
              ? 'whatsapp'
              : pc.type === 'sms'
                ? 'sms'
                : pc.type === 'email'
                  ? 'email'
                  : 'ota_message',
          ).data ?? 'ota_message';
        const firstDate = pc.messages[0]?.date
          ? new Date(pc.messages[0].date).toISOString()
          : c.createdAt;
        const lastMsgDate = pc.messages.at(-1)?.date;
        const lastDate = lastMsgDate ? new Date(lastMsgDate).toISOString() : firstDate;
        const parsedConv = ConversationSchema.safeParse({
          id: convId,
          tenantId,
          channel,
          status: 'ended',
          scope: {
            verification: 'verified',
            guestVerification: 'booking_reference',
            reservationId: resId,
            unitId: c.scope.unitIds[0] ?? null,
            propertyId: c.scope.propertyId,
            guestId: guestIdOf(tenantId, resId),
            caseId: null,
            expiresAt: null,
          },
          language: null,
          provider: { name: pc.type.slice(0, 64) || 'pms', sessionRef: convId },
          startedBy: { kind: 'guest', id: resId, displayName: null },
          startedAt: firstDate,
          lastTurnAt: lastDate,
          endedAt: lastDate,
          endReason: 'completed',
          caseIds: [c.id],
          turnCount: pc.messages.length,
        });
        if (!parsedConv.success) continue;
        convById.set(convId, parsedConv.data);
        for (const msg of pc.messages) {
          if (!UUID_RE.test(msg.id) || !msg.body.trim()) continue;
          const tId = turnIdOf(msg.id);
          const at = new Date(msg.date).toISOString();
          const speaker = msg.isIncoming ? 'guest' : msg.isAutomation ? 'assistant' : 'staff';
          const parsedTurn = ConversationTurnSchema.safeParse({
            id: tId,
            conversationId: convId,
            revision: 1,
            speaker,
            speakerRef:
              speaker === 'guest'
                ? { kind: 'guest', id: resId, displayName: null }
                : speaker === 'staff'
                  ? { kind: 'staff', id: 'staff', displayName: msg.sentBy?.slice(0, 200) ?? null }
                  : { kind: 'system', id: 'station', displayName: 'Station' },
            text: {
              original: redactText(msg.body).slice(0, 8000),
              language: null,
              translation: null,
            },
            final: true,
            signal: null,
            about: { caseId: null, problemId: null },
            observedAt: at,
            acceptedAt: at,
            audio: null,
            asr: null,
            supersedesRevision: null,
            supersededByRevision: null,
            attachmentIds: [],
          });
          if (parsedTurn.success) turnByKey.set(`${convId}:${tId}`, parsedTurn.data);
        }
      }
    }
  }

  const turns = [...turnByKey.values()].sort(
    (a, b) =>
      a.observedAt.localeCompare(b.observedAt) ||
      a.acceptedAt.localeCompare(b.acceptedAt) ||
      a.id.localeCompare(b.id),
  );
  const turnCounts = new Map<string, number>();
  for (const t of turns) {
    turnCounts.set(t.conversationId, (turnCounts.get(t.conversationId) ?? 0) + 1);
  }
  const conversations = [...convById.values()]
    .map((conv) => ({
      ...conv,
      caseIds: conv.caseIds.includes(c.id) ? conv.caseIds : [...conv.caseIds, c.id],
      turnCount: Math.max(conv.turnCount, turnCounts.get(conv.id) ?? 0),
    }))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  const conversationIds = [
    ...new Set([...c.conversationIds, ...conversations.map((conv) => conv.id)]),
  ] as ConversationId[];

  return { conversations, turns, conversationIds };
};
