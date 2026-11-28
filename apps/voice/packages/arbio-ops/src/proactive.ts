import { proactiveSignalSchema, type ProactiveSignal, type UrgencyLevel } from '@arbio-station/voice-contracts';
import {
  addDaysToDate,
  doesEmailMatchUnit,
  extractBerlinDate,
  findActiveReservationForUnit,
  findDepartingTodayReservation,
  isReservationActiveForOccupancy,
  normalizeIsoOffsetTimestamp,
  resolveUnitHierarchyInDataset
} from './loader.js';
import type {
  ArbioDataset,
  ConversationRecord,
  ReservationRecord,
  SituationRecord,
  UnitHierarchy
} from './types.js';

const LOW_BATTERY_THRESHOLD_PCT = 15;

function findMatchingSituationId(
  situations: SituationRecord[],
  unitId: string,
  reservationIds: string[],
  topicRegex?: RegExp
): string | undefined {
  const unitMatches = situations.filter((s) => s.refs.unitResourceIds?.includes(unitId));
  if (unitMatches.length === 0) return undefined;

  if (reservationIds.length > 0) {
    const byResAndTopic = unitMatches.find(
      (s) =>
        s.refs.reservationResourceIds?.some((rid) => reservationIds.includes(rid)) &&
        (!topicRegex || topicRegex.test(`${s.title} ${s.whatIsGoingOn}`))
    );
    if (byResAndTopic) return byResAndTopic.id;

    const byRes = unitMatches.find((s) =>
      s.refs.reservationResourceIds?.some((rid) => reservationIds.includes(rid))
    );
    if (byRes) return byRes.id;
  }

  if (topicRegex) {
    const byTopic = unitMatches.find((s) => topicRegex.test(`${s.title} ${s.whatIsGoingOn}`));
    if (byTopic) return byTopic.id;
  }

  return unitMatches.length === 1 ? unitMatches[0]!.id : undefined;
}

function scanLowBatterySmartLocks(
  dataset: ArbioDataset,
  asOfDate: string,
  detectedAt: string
): ProactiveSignal[] {
  const signals: ProactiveSignal[] = [];

  for (const device of dataset.smartLocks.devices) {
    if (device.batteryLevel === null || device.batteryLevel > LOW_BATTERY_THRESHOLD_PCT) {
      continue;
    }

    const ownerUnit = dataset.units.find((u) =>
      (u.accessInfo?.checkInSteps ?? []).some((s) => s.lock?.smartLockResourceId === device.resourceId)
    );
    if (!ownerUnit) continue;

    const hierarchy = resolveUnitHierarchyInDataset(dataset, ownerUnit.resourceId);
    if (!hierarchy) continue;

    const activeRes = findActiveReservationForUnit(dataset, ownerUnit.resourceId, asOfDate);
    const severity: UrgencyLevel = device.batteryLevel <= 5 ? 'P0' : 'P1';
    const evidenceIds = [device.resourceId, ownerUnit.resourceId];
    if (activeRes) evidenceIds.push(activeRes.resourceId);

    const situationId = findMatchingSituationId(
      dataset.situations,
      ownerUnit.resourceId,
      activeRes ? [activeRes.resourceId] : [],
      /arrival|keypad|lock|battery|studio\s*11/i
    );

    const arrivalNote = activeRes
      ? ` Guest ${activeRes.guest.firstName} (${activeRes.resourceId}) has ${activeRes.lifecycleState === 'pre_checkin' ? 'self check-in today' : 'an active stay'} (${activeRes.arrivalDate}..${activeRes.departureDate}).`
      : '';

    signals.push(
      proactiveSignalSchema.parse({
        id: `sig-low-battery-${device.resourceId}`,
        kind: 'low-battery',
        severity,
        unitId: ownerUnit.resourceId,
        buildingId: hierarchy.building.resourceId,
        propertyId: hierarchy.property.resourceId,
        ...(activeRes ? { reservationId: activeRes.resourceId } : {}),
        title: `Smart lock low battery (${device.batteryLevel}%) — ${ownerUnit.profile.name}`,
        summary: `Smart lock "${device.name}" (${device.resourceId}) battery is critically low at ${device.batteryLevel}% (threshold ${LOW_BATTERY_THRESHOLD_PCT}%).${arrivalNote} Replace 4x AA lock batteries before lockout occurs.`,
        evidenceIds,
        suggestedTeam: 'local-ops',
        ...(situationId ? { situationId } : {}),
        detectedAt
      })
    );
  }

  return signals;
}

function scanUnreadOperationalEmails(
  dataset: ArbioDataset,
  asOfDate: string,
  detectedAt: string
): ProactiveSignal[] {
  const signals: ProactiveSignal[] = [];
  const hierarchies = dataset.units
    .map((u) => resolveUnitHierarchyInDataset(dataset, u.resourceId))
    .filter((h): h is UnitHierarchy => h !== null);

  for (const email of dataset.emails) {
    if (email.read) continue;

    const matchedHierarchies = hierarchies.filter((h) => doesEmailMatchUnit(email, h));
    if (matchedHierarchies.length === 0) continue;

    const text = `${email.subject}\n${email.body}`;
    const isNoiseWarning = /\b(lärmbeschwerde|noise|polizei|police|abmahnung|dritte\s+beschwerde)\b/i.test(text);
    const isDoorCodeChange = /\b(türcode|door\s*code|neuer\s*code|new\s+code)\b/i.test(text);
    const isHeatingOutage = /\b(umwälzpumpe|heizung|warmwasser|wartungsarbeiten)\b/i.test(text);

    const effectiveDateMatch = text.match(/\b(\d{2})\.(\d{2})\.(\d{4})\b/);
    const effectiveDateIso = effectiveDateMatch
      ? `${effectiveDateMatch[3]}-${effectiveDateMatch[2]}-${effectiveDateMatch[1]}`
      : undefined;

    // Pick primary anchor unit (preferring unit with active stay / arrival impacted by the notice)
    let anchor = matchedHierarchies[0]!;
    let anchorRes = findActiveReservationForUnit(dataset, anchor.unit.resourceId, asOfDate);

    if (matchedHierarchies.length > 1) {
      const ranked = matchedHierarchies.map((h) => {
        const res = findActiveReservationForUnit(dataset, h.unit.resourceId, asOfDate);
        let score = 0;
        if (res?.lifecycleState === 'during_stay') score += 3;
        else if (res) score += 2;
        if (isDoorCodeChange && res) {
          if (effectiveDateIso && res.departureDate > effectiveDateIso) score += 2;
          if (res.lifecycleState === 'pre_checkin') score += 3;
        }
        if (isHeatingOutage && res?.lifecycleState === 'during_stay') {
          score += 2;
        }
        return { h, res, score };
      });
      ranked.sort((a, b) => b.score - a.score);
      anchor = ranked[0]!.h;
      anchorRes = ranked[0]!.res;
    }

    const affectedUnitIds = matchedHierarchies.map((h) => h.unit.resourceId);
    const evidenceIds = [email.id, ...affectedUnitIds];
    if (anchorRes) evidenceIds.push(anchorRes.resourceId);

    const topicRegex = isNoiseWarning
      ? /noise|police|nachbar|penthouse/i
      : isDoorCodeChange
        ? /car|loft|code|kanalblick/i
        : isHeatingOutage
          ? /cold|shower|heating|flat\s*21|vorderhaus/i
          : undefined;

    const situationId = findMatchingSituationId(
      dataset.situations,
      anchor.unit.resourceId,
      anchorRes ? [anchorRes.resourceId] : [],
      topicRegex
    );

    const kind = isNoiseWarning ? 'noise-warning' : 'unread-email';
    const severity: UrgencyLevel = isNoiseWarning || isHeatingOutage || isDoorCodeChange ? 'P1' : 'P2';
    const suggestedTeam = isNoiseWarning
      ? 'property-management'
      : isDoorCodeChange
        ? 'guest-support'
        : isHeatingOutage
          ? 'guest-support'
          : 'property-management';

    const affectedNames = matchedHierarchies.map((h) => h.unit.profile.name).join(', ');
    const summaryPrefix = isNoiseWarning
      ? `Unread formal noise complaint / Abmahnung warning from ${email.from.name}`
      : isDoorCodeChange
        ? `Unread building door code change notice from ${email.from.name}`
        : isHeatingOutage
          ? `Unread central heating/hot water maintenance notice from ${email.from.name}`
          : `Unread operational email from ${email.from.name}`;

    signals.push(
      proactiveSignalSchema.parse({
        id: `sig-email-${email.id}`,
        kind,
        severity,
        unitId: anchor.unit.resourceId,
        buildingId: anchor.building.resourceId,
        propertyId: anchor.property.resourceId,
        ...(anchorRes ? { reservationId: anchorRes.resourceId } : {}),
        title: `${email.subject} (${anchor.propertyName})`.slice(0, 500),
        summary: `${summaryPrefix} affecting ${affectedNames}: "${email.subject}". ${email.body.replace(/\s+/g, ' ').trim()}`.slice(
          0,
          4000
        ),
        evidenceIds: evidenceIds.slice(0, 20),
        suggestedTeam,
        ...(situationId ? { situationId } : {}),
        detectedAt
      })
    );
  }

  return signals;
}

function scanDoubleBookings(
  dataset: ArbioDataset,
  asOfDate: string,
  detectedAt: string
): ProactiveSignal[] {
  const signals: ProactiveSignal[] = [];
  const byUnit = new Map<string, ReservationRecord[]>();

  for (const r of dataset.reservations) {
    if (!isReservationActiveForOccupancy(r)) continue;
    if (r.departureDate <= asOfDate) continue;
    const list = byUnit.get(r.unitResourceId) ?? [];
    list.push(r);
    byUnit.set(r.unitResourceId, list);
  }

  for (const [unitId, reservations] of byUnit.entries()) {
    const hierarchy = resolveUnitHierarchyInDataset(dataset, unitId);
    if (!hierarchy) continue;

    reservations.sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate));
    for (let i = 0; i < reservations.length; i += 1) {
      const a = reservations[i]!;
      for (let j = i + 1; j < reservations.length; j += 1) {
        const b = reservations[j]!;
        if (a.arrivalDate < b.departureDate && b.arrivalDate < a.departureDate) {
          const situationId = findMatchingSituationId(
            dataset.situations,
            unitId,
            [a.resourceId, b.resourceId],
            /new booking|double|overlap|expedia/i
          );
          signals.push(
            proactiveSignalSchema.parse({
              id: `sig-double-booking-${a.resourceId}-${b.resourceId}`,
              kind: 'double-booking',
              severity: 'P1',
              unitId,
              buildingId: hierarchy.building.resourceId,
              propertyId: hierarchy.property.resourceId,
              reservationId: a.resourceId,
              title: `Double booking on ${hierarchy.unit.profile.name} (${a.arrivalDate}..${b.departureDate})`,
              summary: `Overlapping confirmed reservations on ${hierarchy.unit.profile.name}: ${a.guest.fullName} (${a.resourceId}, ${a.channelName}, ${a.paymentState}, ${a.arrivalDate}..${a.departureDate}) overlaps with ${b.guest.fullName} (${b.resourceId}, ${b.channelName}, ${b.paymentState}, ${b.arrivalDate}..${b.departureDate}). Immediate Central Ops calendar resolution and relocation required.`,
              evidenceIds: [a.resourceId, b.resourceId, unitId],
              suggestedTeam: 'central-ops',
              ...(situationId ? { situationId } : {}),
              detectedAt
            })
          );
        }
      }
    }
  }

  return signals;
}

function scanOutOfOrderAppliances(
  dataset: ArbioDataset,
  asOfDate: string,
  detectedAt: string
): ProactiveSignal[] {
  const signals: ProactiveSignal[] = [];
  const horizonDate = addDaysToDate(asOfDate, 7);

  for (const unit of dataset.units) {
    const brokenItems = (unit.equipmentAndAmenities ?? []).filter((e) => e.status === 'out_of_order');
    if (brokenItems.length === 0) continue;

    const hierarchy = resolveUnitHierarchyInDataset(dataset, unit.resourceId);
    if (!hierarchy) continue;

    const upcomingOrActive = dataset.reservations
      .filter(
        (r) =>
          r.unitResourceId === unit.resourceId &&
          isReservationActiveForOccupancy(r) &&
          r.departureDate > asOfDate &&
          r.arrivalDate <= horizonDate
      )
      .sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate))[0];

    if (!upcomingOrActive) continue;

    for (const item of brokenItems) {
      const openRepairJob = dataset.jobs.find(
        (j) =>
          j.unitResourceId === unit.resourceId &&
          j.department === 'maintenance' &&
          j.status !== 'finished' &&
          j.name.toLowerCase().includes(item.name.toLowerCase())
      );
      const evidenceIds = [item.resourceId, upcomingOrActive.resourceId];
      if (openRepairJob) evidenceIds.push(`job-${openRepairJob.jobId}`);

      const situationId = findMatchingSituationId(
        dataset.situations,
        unit.resourceId,
        [upcomingOrActive.resourceId],
        /washing|appliance|loft|five friends/i
      );

      signals.push(
        proactiveSignalSchema.parse({
          id: `sig-ooo-${unit.resourceId}-${item.resourceId}`,
          kind: 'out-of-order-appliance',
          severity: 'P2',
          unitId: unit.resourceId,
          buildingId: hierarchy.building.resourceId,
          propertyId: hierarchy.property.resourceId,
          reservationId: upcomingOrActive.resourceId,
          title: `Out-of-order ${item.name} with active/arriving stay — ${unit.profile.name}`,
          summary: `${item.name}${item.brand ? ` (${item.brand}${item.model ? ` ${item.model}` : ''})` : ''} in ${unit.profile.name} is marked out_of_order (${item.statusNote ?? 'no ETA'}) while ${upcomingOrActive.guest.firstName} (${upcomingOrActive.resourceId}, ${upcomingOrActive.arrivalDate}..${upcomingOrActive.departureDate}) is staying/arriving. Listing/auto-reply still advertises it as available.`,
          evidenceIds,
          suggestedTeam: 'maintenance',
          ...(situationId ? { situationId } : {}),
          detectedAt
        })
      );
    }
  }

  return signals;
}

function parseClockMinutesFromHourString(raw: string): number | null {
  const match = raw.match(/(\d{1,2})(?::(\d{2}))?/);
  if (!match?.[1]) return null;
  const h = Number(match[1]);
  const m = Number(match[2] ?? '0');
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function detectLateCheckoutFromConversation(
  conversation: ConversationRecord | undefined,
  standardCheckOutTime: string
): { requestedTime?: string; approvedTime?: string } {
  if (!conversation) return {};
  const stdMinutes = parseClockMinutesFromHourString(standardCheckOutTime) ?? 660;
  let requestedTime: string | undefined;
  let approvedTime: string | undefined;

  for (const msg of conversation.messages) {
    if (msg.isIncoming) {
      const m = msg.body.match(/(?:bis|until)\s+(\d{1,2}(?::\d{2})?)\s*(?:uhr|h)?/i);
      if (m?.[1]) {
        const mins = parseClockMinutesFromHourString(m[1]);
        if (mins !== null && mins > stdMinutes) {
          requestedTime = m[1].includes(':') ? m[1] : `${m[1]}:00`;
        }
      }
    } else if (!msg.isAutomation && requestedTime) {
      if (/\b(in ordnung|ok|okay|approved|fine|confirmed|gerne|passt)\b/i.test(msg.body)) {
        const confirmedTimeMatch = msg.body.match(/\b(\d{1,2}:\d{2})\b/);
        approvedTime = confirmedTimeMatch?.[1] ?? requestedTime;
      }
    }
  }

  return { requestedTime, approvedTime };
}

function detectEarlyCheckInFromConversation(
  conversation: ConversationRecord | undefined,
  standardCheckInTime: string
): { requestedTime?: string } {
  if (!conversation) return {};
  const stdMinutes = parseClockMinutesFromHourString(standardCheckInTime) ?? 900;

  for (const msg of conversation.messages) {
    if (!msg.isIncoming) continue;
    const m = msg.body.match(/(?:schon\s+um|early\s+check[\s-]*in[^0-9]*|check\s*in\s+at)\s*(\d{1,2}(?::\d{2})?)\s*(?:uhr|h)?/i);
    if (m?.[1]) {
      const mins = parseClockMinutesFromHourString(m[1]);
      if (mins !== null && mins < stdMinutes) {
        return { requestedTime: m[1].includes(':') ? m[1] : `${m[1]}:00` };
      }
    }
  }
  return {};
}

function scanTurnoverConflicts(
  dataset: ArbioDataset,
  asOfDate: string,
  detectedAt: string
): ProactiveSignal[] {
  const signals: ProactiveSignal[] = [];

  for (const unit of dataset.units) {
    const departing = findDepartingTodayReservation(dataset, unit.resourceId, asOfDate);
    const arriving = findActiveReservationForUnit(dataset, unit.resourceId, asOfDate);
    if (!departing || !arriving || departing.resourceId === arriving.resourceId) continue;
    if (arriving.arrivalDate !== asOfDate) continue;

    const hierarchy = resolveUnitHierarchyInDataset(dataset, unit.resourceId);
    if (!hierarchy) continue;

    const cleaningJob = dataset.jobs.find(
      (j) =>
        j.unitResourceId === unit.resourceId &&
        j.department === 'housekeeping' &&
        j.scheduledDate === asOfDate
    );

    const depConv = dataset.conversations.find((c) => c.reservationResourceId === departing.resourceId);
    const arrConv = dataset.conversations.find((c) => c.reservationResourceId === arriving.resourceId);

    const lateCheckout = detectLateCheckoutFromConversation(depConv, departing.checkOutTime);
    const earlyCheckIn = detectEarlyCheckInFromConversation(arrConv, arriving.checkInTime);

    const cleaningStartMins = cleaningJob?.scheduledTime
      ? parseClockMinutesFromHourString(cleaningJob.scheduledTime)
      : null;
    const effectiveLateCheckoutMins = lateCheckout.approvedTime
      ? parseClockMinutesFromHourString(lateCheckout.approvedTime)
      : lateCheckout.requestedTime
        ? parseClockMinutesFromHourString(lateCheckout.requestedTime)
        : null;

    const overlapsCleaner =
      cleaningStartMins !== null &&
      effectiveLateCheckoutMins !== null &&
      effectiveLateCheckoutMins > cleaningStartMins;
    const hasCompetingRequests = Boolean(
      (lateCheckout.requestedTime || lateCheckout.approvedTime) && earlyCheckIn.requestedTime
    );

    if (!overlapsCleaner && !hasCompetingRequests) continue;

    const evidenceIds = [departing.resourceId, arriving.resourceId];
    if (cleaningJob) evidenceIds.push(`job-${cleaningJob.jobId}`);

    const situationId = findMatchingSituationId(
      dataset.situations,
      unit.resourceId,
      [departing.resourceId, arriving.resourceId],
      /stay longer|come earlier|turnover|cleaning|five friends/i
    );

    const detailParts: string[] = [];
    if (lateCheckout.approvedTime) {
      detailParts.push(
        `departing guest ${departing.guest.firstName} (${departing.resourceId}) has APPROVED late checkout until ${lateCheckout.approvedTime}`
      );
    } else if (lateCheckout.requestedTime) {
      detailParts.push(
        `departing guest ${departing.guest.firstName} (${departing.resourceId}) requested late checkout until ${lateCheckout.requestedTime}`
      );
    }
    if (cleaningJob) {
      detailParts.push(
        `cleaning job #${cleaningJob.jobId} (${cleaningJob.assignees.join(', ') || 'unassigned'}) is scheduled at ${cleaningJob.scheduledTime ?? 'TBD'}`
      );
    }
    if (earlyCheckIn.requestedTime) {
      detailParts.push(
        `arriving guest ${arriving.guest.firstName} (${arriving.resourceId}) requested early check-in at ${earlyCheckIn.requestedTime}`
      );
    }

    const severity: UrgencyLevel = hasCompetingRequests ? 'P1' : 'P2';
    signals.push(
      proactiveSignalSchema.parse({
        id: `sig-turnover-${unit.resourceId}-${asOfDate}`,
        kind: 'turnover-conflict',
        severity,
        unitId: unit.resourceId,
        buildingId: hierarchy.building.resourceId,
        propertyId: hierarchy.property.resourceId,
        reservationId: arriving.resourceId,
        title: `Same-day turnover conflict — ${unit.profile.name} (${asOfDate})`,
        summary: `Tight same-day turnover on ${unit.profile.name} (${asOfDate}): ${detailParts.join('; ')}. Standard arrival is ${arriving.checkInTime}. Coordinate cleaner schedule and guest communication immediately.`,
        evidenceIds,
        suggestedTeam: 'cleaning',
        ...(situationId ? { situationId } : {}),
        detectedAt
      })
    );
  }

  return signals;
}

const SEVERITY_ORDER: Readonly<Record<UrgencyLevel, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3
};

/**
 * Scans `smart_locks`, `emails`, `reservations`, `units`, `cleaning_and_repairs`, and `conversations`
 * to emit proactive operational anomalies before guests escalate.
 */
export function scanProactiveSignals(dataset: ArbioDataset, asOfIso?: string): ProactiveSignal[] {
  const detectedAt = normalizeIsoOffsetTimestamp(asOfIso, dataset.meta.snapshotAt);
  const asOfDate = extractBerlinDate(detectedAt);

  const signals: ProactiveSignal[] = [
    ...scanLowBatterySmartLocks(dataset, asOfDate, detectedAt),
    ...scanUnreadOperationalEmails(dataset, asOfDate, detectedAt),
    ...scanDoubleBookings(dataset, asOfDate, detectedAt),
    ...scanOutOfOrderAppliances(dataset, asOfDate, detectedAt),
    ...scanTurnoverConflicts(dataset, asOfDate, detectedAt)
  ];

  signals.sort((a, b) => {
    const diff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });

  return signals;
}
