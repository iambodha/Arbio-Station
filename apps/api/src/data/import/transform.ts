import type {
  contacts,
  conversations,
  conversationTurns,
  devices,
  emails,
  evalSituations,
  guests,
  knowledgeArticles,
  knowledgeLinks,
  knowledgeRevisions,
  properties,
  propertyContacts,
  ReliabilityStats,
  reservations,
  ScheduleWindow,
  unitEquipment,
  units,
  workOrderAssignees,
  workOrders,
} from '../../db/evidence-schema.js';
import { contactIdOf, conversationIdOf, guestIdOf, turnIdOf } from './ids.js';
import type { PackIndex } from './pack-index.js';
import type { ArbioPack, KnowledgeRecord, UnitRecord } from './pack-types.js';
import { zonedToUtc } from './time.js';

/**
 * Pure transform: scrubbed pack → typed rows per table (D-001 / S5 §4.1 mapping). Rows carry
 * everything except tenant_id / created_at / source_lineage, which the writer adds.
 */

type Insert<T extends { $inferInsert: unknown }> = Omit<
  T['$inferInsert'],
  'tenantId' | 'createdAt' | 'sourceLineage'
>;

export interface Staged<T> {
  readonly values: T;
  readonly file: string | null;
  readonly recordId: string | null;
  readonly path: string | null;
}

const staged = <T>(
  values: T,
  file: string | null,
  recordId: string | null,
  path: string | null = null,
): Staged<T> => ({
  values,
  file,
  recordId,
  path,
});

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec => (v !== null && typeof v === 'object' ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
const minor = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null;
const date = (v: unknown): Date | null => (typeof v === 'string' ? new Date(v) : null);

/** "Lindenhofer Straße 38" and "Lindenhofer Str. 38" → "lindenhofer str 38". */
export const normaliseStreet = (text: string): string =>
  text
    .toLowerCase()
    .replace(/stra(?:ß|ss)e/g, 'str')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const CHANNEL: Record<string, string> = {
  airbnb: 'ota_message',
  bookingcom: 'ota_message',
  expedia: 'ota_message',
  homeaway: 'ota_message',
  whatsapp: 'whatsapp',
  email: 'email',
  sms: 'sms',
};

const CONTACT_KIND: Record<string, string> = {
  Team: 'team',
  Employee: 'employee',
  Technician: 'technician',
  Cleaner: 'cleaner',
  Owner: 'owner',
  Tool: 'tool',
  System: 'system',
};

const POC_KIND: Record<string, string> = {
  owner: 'owner',
  property_manager_external: 'building_management',
  property_manager_arbio: 'property_manager',
};

/** Capability keywords (D-004): structured skills an agent can filter vendors by. */
const CAPABILITY_RULES: readonly (readonly [string, RegExp])[] = [
  ['heating', /heating|boiler|gastherme|heizung/i],
  ['plumbing', /plumbing|installateur|drain|sanitär/i],
  ['electrical', /electric|elektro/i],
  ['appliances', /appliance|washing machine/i],
  ['pest_control', /pest|bed bug|schädling/i],
  ['cleaning', /clean|sauber/i],
  ['painting', /paint|maler/i],
  ['locks', /lock|key/i],
  ['guest_communication', /guest communication|answers guests/i],
  ['property_management', /property manage|field ops|on site/i],
  ['calendar_relocation', /calendar|relocation|availability/i],
  ['compensation', /compensation|refund|review/i],
  ['payments', /payment|deposit|payout|invoice/i],
  ['owner', /^owner/i],
  ['building_management', /hausverwaltung|building management/i],
];

export const capabilitiesOf = (text: string): string[] =>
  CAPABILITY_RULES.filter(([, re]) => re.test(text)).map(([cap]) => cap);

const DAY_INDEX: Record<string, number> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

const daysOf = (clause: string): number[] => {
  const c = clause.toLowerCase();
  if (/every day|daily|jeden tag/.test(c)) return [1, 2, 3, 4, 5, 6, 7];
  if (/weekend/.test(c)) return [6, 7];
  if (/weekdays/.test(c)) return [1, 2, 3, 4, 5];
  const range =
    /(mon|tue|wed|thu|fri|sat|sun)[a-z]*\s+(?:to|-)\s+(mon|tue|wed|thu|fri|sat|sun)/.exec(c);
  if (range?.[1] && range[2]) {
    const from = DAY_INDEX[range[1]] ?? 1;
    const to = DAY_INDEX[range[2]] ?? 7;
    const out: number[] = [];
    for (let d = from; ; d = (d % 7) + 1) {
      out.push(d);
      if (d === to || out.length > 7) break;
    }
    return out;
  }
  return [...c.matchAll(/\b(mon|tue|wed|thu|fri|sat|sun)\b/g)].map(
    (m) => DAY_INDEX[m[1] as string] ?? 0,
  );
};

/** Best-effort parse of free-text hours ("Mon to Fri 08:00 to 18:00. Weekend: on call."). */
export const scheduleWindowsOf = (availability: string | null): ScheduleWindow[] => {
  if (!availability) return [];
  const windows: ScheduleWindow[] = [];
  for (const clause of availability.split(/[.;]\s*|,\s+(?=[A-Z])/)) {
    const days = daysOf(clause);
    const time = /(\d{1,2}:\d{2})\s*(?:to|-|bis)\s*(\d{1,2}:\d{2})/i.exec(clause);
    const onCall = /on call|emergency|night phone/i.test(clause);
    if (days.length === 0 && !(time && /every day|shifts/i.test(clause))) continue;
    windows.push({
      days: days.length > 0 ? days : [1, 2, 3, 4, 5, 6, 7],
      from: (time?.[1] ?? '00:00').padStart(5, '0'),
      to: (time?.[2] ?? '24:00').padStart(5, '0'),
      mode: onCall ? 'on_call' : 'regular',
    });
  }
  return windows;
};

export interface KnowledgeFreshness {
  readonly state: 'current' | 'stale_suspected';
  readonly effectiveUntil: Date | null;
  readonly reason: string | null;
}

/**
 * D-012 rule (data-driven, no hand list): a wifi article linked to a unit is stale when it does
 * not mention the unit's current network name; it stopped being valid when the router was last
 * replaced (latest finished router/wifi work order after the article was written) or, without
 * such a job, when the unit record was last updated.
 */
export const knowledgeFreshness = (k: KnowledgeRecord, index: PackIndex): KnowledgeFreshness => {
  const current: KnowledgeFreshness = { state: 'current', effectiveUntil: null, reason: null };
  if (!k.latestRevision.tags.some((t) => /^(wifi|internet|wlan)$/i.test(t))) return current;
  const written = new Date(k.latestRevision.createdAt).getTime();
  for (const link of k.links) {
    const unit = index.pack.units.find((u) => u.resourceId === link.resourceId);
    const ssid = str(asRec(asRec(unit?.profile).wifiDetails).ssid);
    if (!unit || !ssid || k.latestRevision.bodyMarkdown.includes(ssid)) continue;
    const job = index.pack.jobs
      .filter(
        (j) =>
          j.unitResourceId === unit.resourceId &&
          j.finishedAt &&
          new Date(j.finishedAt).getTime() > written &&
          /router|wifi|wlan|internet/i.test(`${j.name} ${j.notes ?? ''}`),
      )
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
    const until = job?.finishedAt ?? str(asRec(unit).updatedAt);
    return {
      state: 'stale_suspected',
      effectiveUntil: until ? new Date(until) : null,
      reason: job
        ? `${index.unitName(unit.resourceId)} now uses network "${ssid}" since work order #${job.jobId}; this article describes a different network.`
        : `${index.unitName(unit.resourceId)} now uses network "${ssid}"; this article describes a different network.`,
    };
  }
  return current;
};

const GUEST_TAGS = new Set(['guest-faq', 'house-manual', 'house-rules', 'local']);
const STAFF_TAGS = new Set(['internal', 'owner', 'technical', 'history', 'access']);

/** Knowledge visibility (D-011): guest only for guest-facing tags and never with staff tags. */
export const knowledgeVisibility = (k: KnowledgeRecord): 'guest' | 'staff' => {
  const tags = k.latestRevision.tags;
  if (!k.aiEligible || tags.some((t) => STAFF_TAGS.has(t))) return 'staff';
  return tags.some((t) => GUEST_TAGS.has(t)) ? 'guest' : 'staff';
};

const BUILDING_ALIASES: readonly (readonly [RegExp, RegExp])[] = [
  [/front building|vorderhaus/i, /front building|vorderhaus|\bVH\b/i],
  [/back building|hinterhaus/i, /back building|hinterhaus|\bHH\b/i],
];

export interface OperationalRows {
  readonly properties: Staged<Insert<typeof properties>>[];
  readonly units: Staged<Insert<typeof units>>[];
  readonly unitEquipment: Staged<Insert<typeof unitEquipment>>[];
  readonly guests: Staged<Insert<typeof guests>>[];
  readonly reservations: Staged<Insert<typeof reservations>>[];
  readonly conversations: Staged<Insert<typeof conversations>>[];
  readonly conversationTurns: Staged<Insert<typeof conversationTurns>>[];
  readonly contacts: Staged<Insert<typeof contacts>>[];
  readonly propertyContacts: Staged<Insert<typeof propertyContacts>>[];
  readonly workOrders: Staged<Insert<typeof workOrders>>[];
  readonly workOrderAssignees: Staged<Insert<typeof workOrderAssignees>>[];
  readonly devices: Staged<Insert<typeof devices>>[];
  readonly knowledgeArticles: Staged<Insert<typeof knowledgeArticles>>[];
  readonly knowledgeRevisions: Staged<Insert<typeof knowledgeRevisions>>[];
  readonly knowledgeLinks: Staged<Insert<typeof knowledgeLinks>>[];
  readonly emails: Staged<Insert<typeof emails>>[];
  readonly evalSituations: Staged<Insert<typeof evalSituations>>[];
  /** Lookups the evidence builder reuses. */
  readonly lookup: {
    readonly guestIdOfReservation: ReadonlyMap<string, string>;
    readonly contactIdByName: ReadonlyMap<string, string>;
    readonly contactNodes: ReadonlyMap<string, readonly string[]>;
    readonly emailResolution: ReadonlyMap<
      string,
      { propertyId: string | null; buildingId: string | null; unitId: string | null }
    >;
    readonly freshness: ReadonlyMap<string, KnowledgeFreshness>;
    readonly wifiSecretIdOfUnit: ReadonlyMap<string, string>;
  };
}

const GUEST_PII_FIELDS = [
  'firstName',
  'lastName',
  'fullName',
  'email',
  'phone',
  'reservationPagePhone',
  'city',
  'address',
  'zipCode',
  'identity',
] as const;

export interface TransformOptions {
  readonly tenantId: string;
  /** unit id → vault id of its wifi password (from the scrubber). */
  readonly wifiSecretIdOfUnit: ReadonlyMap<string, string>;
}

export const transformPack = (
  pack: ArbioPack,
  index: PackIndex,
  options: TransformOptions,
): OperationalRows => {
  const { tenantId } = options;
  const { ds } = index;

  // Property layers, parents first (self-referencing FK).
  const depth = { city: 0, property: 1, building: 2 } as const;
  const layers = pack.propertyLayers
    .map((l, i) => ({ l, i }))
    .sort((a, b) => depth[a.l.layer] - depth[b.l.layer] || a.i - b.i);
  const layerByPms = new Map(pack.propertyLayers.map((l) => [l.pmsId, l]));
  const propertyRows = layers.map(({ l, i }) => {
    const profile = asRec(l.profile);
    const address = asRec(profile.address);
    const op = asRec(l.operationalInfo);
    const street = str(address.street);
    const house = str(address.houseNumber);
    return staged<Insert<typeof properties>>(
      {
        id: l.resourceId,
        layer: l.layer,
        parentId: l.parent ? (layerByPms.get(l.parent)?.resourceId ?? null) : null,
        pmsId: l.pmsId,
        idReference: l.idReference,
        name: index.nodeName(l.resourceId),
        sku: str(asRec(l).sku),
        cityName: l.layer === 'city' ? (l.city ?? null) : str(address.city),
        countryCode: index.countryOfNode(l.resourceId) ?? null,
        timeZone: index.timeZoneOfNode(l.resourceId),
        fullAddress: str(address.fullAddress),
        publicAddress: str(address.publicAddress),
        zipCode: str(address.zipCode),
        streetKey: street && house ? normaliseStreet(`${street} ${house}`) : null,
        operationalNotes: str(op.notes),
        checkInHints: str(op.checkInHints),
        houseRules: l.houseRules ?? null,
        accessSteps: arr(l.accessInfo?.checkInSteps),
        faqs: arr(op.faqs),
        ordinal: i,
        packRecord: l as Rec,
      },
      'properties.json',
      l.resourceId,
    );
  });

  const unitRows = pack.units.map((u, i) => {
    const resolved = ds.resolveUnit(u.resourceId);
    const chain = index.chainOfUnit(u.resourceId);
    const profile = asRec(u.profile);
    const wifi = asRec(profile.wifiDetails);
    const listing = /(\d+)$/.exec(u.idReference)?.[1];
    return staged<Insert<typeof units>>(
      {
        id: u.resourceId,
        buildingId: chain[1] ?? '',
        propertyId: chain[2] ?? '',
        cityId: chain[3] ?? '',
        pmsId: u.pmsId,
        idReference: u.idReference,
        listingNumericId: listing ? Number(listing) : null,
        sku: str(asRec(u).sku),
        name: u.profile.name,
        headline: str(profile.headline),
        description: str(profile.description),
        unitNumber: str(profile.unitNumber),
        unitType: u.profile.unitType,
        floor: int(profile.floor),
        locationInBuilding: u.profile.locationInBuilding,
        maxOccupancy: u.maxOccupancy,
        bedrooms: u.bedrooms,
        maxPetsAllowed: u.maxPetsAllowed,
        timeZone: resolved?.timeZone ?? index.timeZoneOfNode(u.resourceId),
        wifiSsid: str(wifi.ssid),
        wifiSecretId: options.wifiSecretIdOfUnit.get(u.resourceId) ?? null,
        operationalNotes: u.operationalInfo?.notes ?? null,
        technical: u.profile.technical ?? null,
        facilities: u.profile.facilities ?? null,
        faqs: arr(u.operationalInfo?.faqs),
        accessSteps: arr(u.accessInfo?.checkInSteps),
        sourceUpdatedAt: date(asRec(u).updatedAt),
        ordinal: i,
        packRecord: u as Rec,
      },
      'units.json',
      u.resourceId,
    );
  });

  const equipmentRows = pack.units.flatMap((u: UnitRecord) =>
    u.equipmentAndAmenities.map((e, i) => {
      const r = asRec(e);
      return staged<Insert<typeof unitEquipment>>(
        {
          id: e.resourceId,
          unitId: u.resourceId,
          itemType: e.type,
          name: e.name,
          description: str(r.description),
          location: e.location,
          brand: str(r.brand),
          model: str(r.model),
          status: e.status,
          statusNote: e.statusNote,
          availabilityType: str(r.availabilityType),
          isOnDemand: r.isOnDemand === true,
          suppressed: r.suppressed === true,
          notes: str(r.notes),
          instructions: arr(r.instructions),
          ordinal: i,
        },
        'units.json',
        u.resourceId,
        `/equipmentAndAmenities/${i}`,
      );
    }),
  );

  // Guests: one per normalised e-mail (relay addresses differ per booking, so namesakes stay apart).
  const guestRows = new Map<string, Staged<Insert<typeof guests>>>();
  const guestIdOfReservation = new Map<string, string>();
  for (const r of pack.reservations) {
    const g = asRec(r.guest);
    const email = str(g.email)?.toLowerCase();
    const key = email ? `email:${email}` : `name:${r.guest.fullName}|${str(g.phone) ?? ''}`;
    const id = guestIdOf(tenantId, key);
    guestIdOfReservation.set(r.resourceId, id);
    if (guestRows.has(id)) continue;
    guestRows.set(
      id,
      staged<Insert<typeof guests>>(
        {
          id,
          fullName: r.guest.fullName,
          firstName: r.guest.firstName,
          lastName: r.guest.lastName,
          email: str(g.email),
          phone: str(g.phone),
          preferredLanguage: r.guest.preferredLanguage,
          country: str(g.country),
        },
        'reservations.json',
        r.resourceId,
        '/guest',
      ),
    );
  }

  const reservationRows = pack.reservations.map((r, i) => {
    const times = ds.reservationTimes(r);
    const guest = asRec(r.guest);
    const guestPii: Rec = {};
    const guestRest: Rec = {};
    for (const [k, v] of Object.entries(guest)) {
      if ((GUEST_PII_FIELDS as readonly string[]).includes(k)) guestPii[k] = v;
      else guestRest[k] = v;
    }
    const c = r.guest.composition;
    return staged<Insert<typeof reservations>>(
      {
        id: r.resourceId,
        unitId: r.unitResourceId,
        guestId: guestIdOfReservation.get(r.resourceId) ?? null,
        externalId: str(asRec(r).externalId),
        channelName: r.channelName,
        channelReservationId: str(asRec(r).channelReservationId),
        lifecycleState: r.lifecycleState,
        paymentState: r.paymentState,
        arrivalDate: r.arrivalDate,
        departureDate: r.departureDate,
        checkInTime: r.checkInTime,
        checkOutTime: r.checkOutTime,
        checkInAt: times.checkInAt,
        checkOutAt: times.checkOutAt,
        timeZone: ds.resolveUnit(r.unitResourceId)?.timeZone ?? 'Europe/Berlin',
        adults: c.adults,
        children: c.children,
        infants: c.infants,
        pets: c.pets,
        totalPriceMinor: minor(r.totalPrice),
        totalPaidMinor: minor(r.totalPaid),
        currency: r.pricing.currency,
        cancellationPolicy: str(asRec(r).cancellationPolicy),
        language: r.guest.preferredLanguage,
        reservationCreatedAt: date(r.reservationCreatedAt),
        cancelledAt: date(r.cancelledAt),
        guestNotes: r.operationalData?.guestNotes ?? null,
        ordinal: i,
        packRecord: { ...(r as Rec), guest: guestRest },
        guestPii,
      },
      'reservations.json',
      r.resourceId,
    );
  });

  const conversationRows: Staged<Insert<typeof conversations>>[] = [];
  const turnRows: Staged<Insert<typeof conversationTurns>>[] = [];
  pack.conversations.forEach((c, i) => {
    const r = asRec(c);
    const id = conversationIdOf(c.id);
    const { messages, ...rest } = c;
    const dates = messages.map((m) => m.date).sort();
    conversationRows.push(
      staged(
        {
          id,
          externalId: c.id,
          channel: CHANNEL[c.type] ?? 'ota_message',
          channelDetail: c.type,
          status: 'ended',
          reservationId: c.reservationResourceId,
          unitId: index.unitOfReservation(c.reservationResourceId) ?? null,
          guestId: guestIdOfReservation.get(c.reservationResourceId) ?? null,
          language: null,
          hasUnreadMessages: r.hasUnreadMessages === true,
          startedAt: date(dates[0]),
          lastTurnAt: date(r.latestActivityAt) ?? date(dates[dates.length - 1]),
          ordinal: i,
          packRecord: rest as Rec,
        },
        'conversations.json',
        c.id,
      ),
    );
    messages.forEach((m, j) => {
      const attachments = arr(asRec(m).attachments);
      const speaker = m.isIncoming
        ? 'guest'
        : m.sentBy === 'Auto-reply'
          ? 'assistant'
          : m.isAutomation
            ? 'system'
            : 'staff';
      turnRows.push(
        staged(
          {
            id: turnIdOf(m.id),
            revision: 1,
            conversationId: id,
            externalId: m.id,
            ordinal: j,
            speaker,
            speakerName: m.sentBy,
            isAutomation: m.isAutomation,
            textOriginal: m.body,
            language: null,
            translation: null,
            final: true,
            attachmentsText:
              attachments
                .map((a) => str(asRec(a).description))
                .filter(Boolean)
                .join(' · ') || null,
            attachments,
            observedAt: new Date(m.date),
            acceptedAt: new Date(m.date),
            packRecord: m as Rec,
          },
          'conversations.json',
          c.id,
          `/messages/${j}`,
        ),
      );
    });
  });

  // Directory: people + points of contact + unindexed job assignees (D-004).
  const contactRows = new Map<string, Staged<Insert<typeof contacts>>>();
  const contactIdByName = new Map<string, string>();
  const contactIdByEmail = new Map<string, string>();
  const jobsByAssignee = new Map<string, ArbioPack['jobs'][number][]>();
  for (const j of pack.jobs) {
    for (const a of j.assignees) jobsByAssignee.set(a, [...(jobsByAssignee.get(a) ?? []), j]);
  }
  const reliabilityOf = (name: string): ReliabilityStats | null => {
    const jobs = jobsByAssignee.get(name) ?? [];
    if (jobs.length === 0) return null;
    const finished = jobs.filter((j) => j.status === 'finished' && j.finishedAt);
    const onDay = finished.filter((j) => {
      if (!j.scheduledDate || !j.finishedAt) return false;
      const tzName = ds.resolveUnit(j.unitResourceId)?.timeZone ?? 'Europe/Berlin';
      const local = new Intl.DateTimeFormat('en-CA', { timeZone: tzName }).format(
        new Date(j.finishedAt),
      );
      return local === j.scheduledDate;
    });
    const last =
      finished
        .map((j) => new Date(j.finishedAt ?? 0).toISOString())
        .sort()
        .pop() ?? null;
    return {
      jobsAssigned: jobs.length,
      jobsFinished: finished.length,
      finishedOnScheduledDay: onDay.length,
      lastJobAt: last,
    };
  };
  pack.people.forEach((p, i) => {
    const attrs = asRec(p.attributes);
    const channels = arr(asRec(p).contacts).map((c) => ({
      type: str(asRec(c).type) ?? 'other',
      value: str(asRec(c).value) ?? '',
    }));
    const caps = capabilitiesOf(
      `${p.name} ${p.description ?? ''} ${p.type === 'Owner' ? 'owner' : ''}`,
    );
    contactIdByName.set(p.name, p._id);
    for (const c of channels)
      if (c.type === 'email') contactIdByEmail.set(c.value.toLowerCase(), p._id);
    contactRows.set(
      p._id,
      staged(
        {
          id: p._id,
          kind: CONTACT_KIND[p.type] ?? 'vendor',
          name: p.name,
          company: str(attrs.company),
          description: p.description ?? null,
          parentId: p.parent ?? null,
          city: str(attrs.city),
          languages: arr(attrs.languages).filter((l): l is string => typeof l === 'string'),
          capabilities: caps,
          capabilitiesText: caps.join(' ').replace(/_/g, ' ') || null,
          availabilityText: str(attrs.availability),
          scheduleWindows: scheduleWindowsOf(str(attrs.availability)),
          reliability: reliabilityOf(p.name),
          channels,
          status: p.status ?? 'active',
          origin: 'people',
          ordinal: i,
          packRecord: p as Rec,
        },
        'people.json',
        p._id,
      ),
    );
  });
  const propertyContactRows: Staged<Insert<typeof propertyContacts>>[] = [];
  const contactNodes = new Map<string, string[]>();
  const pocSources: { nodeId: string; pocs: unknown[]; file: string }[] = [
    ...pack.propertyLayers.map((l) => ({
      nodeId: l.resourceId,
      pocs: arr(l.pointOfContacts),
      file: 'properties.json',
    })),
    ...pack.units.map((u) => ({
      nodeId: u.resourceId,
      pocs: arr(u.pointOfContacts),
      file: 'units.json',
    })),
  ];
  let pocOrdinal = pack.people.length;
  for (const { nodeId, pocs, file } of pocSources) {
    pocs.forEach((raw, i) => {
      const c = asRec(raw);
      const first = str(c.firstName)?.trim() ?? '';
      const last = str(c.lastName)?.trim() ?? '';
      const name = `${first} ${last}`.trim() || 'Unknown contact';
      const email = str(c.email)?.toLowerCase() ?? null;
      const type = str(c.type) ?? 'other';
      const existing =
        (email ? contactIdByEmail.get(email) : undefined) ??
        contactIdByName.get(name) ??
        contactIdByName.get(last) ??
        [...contactIdByName.entries()].find(
          ([n]) => last.length > 3 && n.toLowerCase().includes(last.toLowerCase()),
        )?.[1];
      let id = existing;
      if (!id) {
        id = contactIdOf(tenantId, email ? `email:${email}` : `name:${name}`);
        if (!contactRows.has(id)) {
          const description =
            type === 'property_manager_external' ? 'Hausverwaltung (building management)' : type;
          const caps = capabilitiesOf(`${name} ${description}`);
          contactRows.set(
            id,
            staged(
              {
                id,
                kind: POC_KIND[type] ?? 'vendor',
                name,
                company: null,
                description,
                parentId: null,
                city: null,
                languages: [],
                capabilities: caps,
                capabilitiesText: caps.join(' ').replace(/_/g, ' ') || null,
                availabilityText: null,
                scheduleWindows: [],
                reliability: null,
                channels: [
                  ...(str(c.email) ? [{ type: 'email', value: str(c.email) ?? '' }] : []),
                  ...(str(c.phone) ? [{ type: 'phone', value: str(c.phone) ?? '' }] : []),
                ],
                status: 'active',
                origin: 'point_of_contact',
                ordinal: pocOrdinal++,
                packRecord: null,
              },
              file,
              nodeId,
              `/pointOfContacts/${i}`,
            ),
          );
          contactIdByName.set(name, id);
          if (email) contactIdByEmail.set(email, id);
        }
      }
      contactNodes.set(id, [...new Set([...(contactNodes.get(id) ?? []), nodeId])]);
      propertyContactRows.push(
        staged({ nodeId, contactId: id, role: type }, file, nodeId, `/pointOfContacts/${i}`),
      );
    });
  }
  for (const name of [...jobsByAssignee.keys()].sort()) {
    if (contactIdByName.has(name)) continue;
    const id = contactIdOf(tenantId, `name:${name}`);
    const caps = capabilitiesOf(name);
    contactIdByName.set(name, id);
    contactRows.set(
      id,
      staged(
        {
          id,
          kind: 'vendor',
          name,
          company: null,
          description: 'External vendor (only known from work orders)',
          parentId: null,
          city: null,
          languages: [],
          capabilities: caps,
          capabilitiesText: caps.join(' ').replace(/_/g, ' ') || null,
          availabilityText: null,
          scheduleWindows: [],
          reliability: reliabilityOf(name),
          channels: [],
          status: 'active',
          origin: 'job_assignee',
          ordinal: pocOrdinal++,
          packRecord: null,
        },
        'cleaning_and_repairs.json',
        name,
      ),
    );
  }

  const workOrderRows = pack.jobs.map((j, i) => {
    const chain = index.chainOfUnit(j.unitResourceId);
    const tzName = ds.resolveUnit(j.unitResourceId)?.timeZone ?? 'Europe/Berlin';
    return staged<Insert<typeof workOrders>>(
      {
        id: String(j.jobId),
        kind: j.department === 'housekeeping' ? 'cleaning' : 'repair',
        department: j.department,
        name: j.name,
        status: j.status,
        statusName: j.statusName,
        workState: j.status === 'finished' ? 'done' : j.scheduledDate ? 'scheduled' : 'unscheduled',
        scheduledDate: j.scheduledDate,
        scheduledTime: j.scheduledTime,
        scheduledAt: j.scheduledDate
          ? zonedToUtc(j.scheduledDate, j.scheduledTime ?? '00:00', tzName)
          : null,
        finishedAt: date(j.finishedAt),
        unitId: j.unitResourceId,
        reservationId: j.reservationResourceId,
        buildingId: chain[1] ?? null,
        propertyId: chain[2] ?? null,
        assigneeNames: [...j.assignees],
        notes: j.notes,
        ordinal: i,
        packRecord: j as Rec,
      },
      'cleaning_and_repairs.json',
      String(j.jobId),
    );
  });
  const assigneeRows = pack.jobs.flatMap((j) =>
    [...new Set(j.assignees)].flatMap((name) => {
      const contactId = contactIdByName.get(name);
      return contactId
        ? [
            staged(
              { workOrderId: String(j.jobId), contactId },
              'cleaning_and_repairs.json',
              String(j.jobId),
            ),
          ]
        : [];
    }),
  );

  const nodesOfLock = new Map<string, string[]>();
  const addLockNode = (steps: readonly unknown[] | undefined, nodeId: string) => {
    for (const s of steps ?? []) {
      const lockId = str(asRec(asRec(s).lock).smartLockResourceId);
      if (lockId)
        nodesOfLock.set(lockId, [...new Set([...(nodesOfLock.get(lockId) ?? []), nodeId])]);
    }
  };
  for (const l of pack.propertyLayers) addLockNode(l.accessInfo?.checkInSteps, l.resourceId);
  for (const u of pack.units) addLockNode(u.accessInfo?.checkInSteps, u.resourceId);
  const deviceRows = pack.smartLocks.devices.map((d, i) => {
    const r = asRec(d);
    return staged<Insert<typeof devices>>(
      {
        id: d.resourceId,
        provider: d.provider,
        externalId: d.externalId,
        name: d.name,
        deviceType: d.type,
        deviceKind: d.deviceKind,
        hasKeypad: typeof r.hasKeypad === 'boolean' ? r.hasKeypad : null,
        status: d.status,
        batteryLevel: int(d.batteryLevel),
        lockState: d.lockState,
        lastSeenAt: new Date(d.lastSeenAt),
        nodeIds: nodesOfLock.get(d.resourceId) ?? [],
        servedUnitIds: [...ds.unitIdsForLock(d.resourceId)],
        ordinal: i,
        packRecord: d as Rec,
      },
      'smart_locks.json',
      d.resourceId,
      `/devices/${i}`,
    );
  });

  const freshness = new Map<string, KnowledgeFreshness>();
  const articleRows = pack.knowledge.map((k, i) => {
    const f = knowledgeFreshness(k, index);
    freshness.set(k.resourceId, f);
    return staged<Insert<typeof knowledgeArticles>>(
      {
        id: k.resourceId,
        status: k.status,
        aiEligible: k.aiEligible,
        visibility: knowledgeVisibility(k),
        freshnessState: f.state,
        freshnessReason: f.reason,
        currentRevision: k.latestRevision.revision,
        title: k.latestRevision.title,
        ordinal: i,
        packRecord: k as Rec,
      },
      'knowledge.json',
      k.resourceId,
    );
  });
  const revisionRows = pack.knowledge.map((k) => {
    const rev = k.latestRevision;
    return staged<Insert<typeof knowledgeRevisions>>(
      {
        articleId: k.resourceId,
        revision: rev.revision,
        title: rev.title,
        summary: str(asRec(rev).summary),
        tagsText: rev.tags.join(' '),
        body: rev.bodyMarkdown,
        authoredAt: new Date(rev.createdAt),
        authoredBy: rev.createdBy,
        effectiveFrom: new Date(rev.createdAt),
        effectiveUntil: freshness.get(k.resourceId)?.effectiveUntil ?? null,
        supersededByRevision: null,
      },
      'knowledge.json',
      k.resourceId,
      '/latestRevision',
    );
  });
  const linkRows = pack.knowledge.flatMap((k) =>
    k.links.map((l, i) =>
      staged<Insert<typeof knowledgeLinks>>(
        {
          articleId: k.resourceId,
          resourceId: l.resourceId,
          resourceType: l.resourceType,
          linkMode: l.linkMode,
        },
        'knowledge.json',
        k.resourceId,
        `/links/${i}`,
      ),
    ),
  );

  // Emails carry no ids: resolve property by street, building by designator, unit by "Top N"/name,
  // and fall back to the sender's own property links (owner / building management).
  const streetIndex = propertyRows
    .filter((p) => p.values.layer === 'property' && p.values.streetKey)
    .map((p) => ({ id: p.values.id, key: p.values.streetKey as string }));
  const emailResolution = new Map<
    string,
    { propertyId: string | null; buildingId: string | null; unitId: string | null }
  >();
  const emailRows = pack.emails.map((e, i) => {
    const r = asRec(e);
    const text = `${e.subject}\n${e.body}`;
    const norm = normaliseStreet(text);
    let propertyId =
      streetIndex.find((s) => new RegExp(`\\b${s.key.replace(/ /g, '\\s+')}\\b`).test(norm))?.id ??
      null;
    if (!propertyId) {
      const sender =
        contactIdByEmail.get(e.from.email.toLowerCase()) ?? contactIdByName.get(e.from.name);
      const fromName = [...contactIdByName.entries()].find(
        ([n]) => n.length > 5 && e.from.name.toLowerCase().includes(n.toLowerCase()),
      )?.[1];
      const node = (contactNodes.get(sender ?? fromName ?? '') ?? [])
        .map((n) => index.chainOfNode(n))
        .map((chain) => chain.find((id) => id.startsWith('prp-')))
        .find(Boolean);
      propertyId = node ?? null;
    }
    let buildingId: string | null = null;
    let unitId: string | null = null;
    if (propertyId) {
      const buildings = pack.propertyLayers.filter(
        (l) => l.layer === 'building' && index.chainOfNode(l.resourceId)[1] === propertyId,
      );
      for (const [label, inText] of BUILDING_ALIASES) {
        const b = buildings.find((bl) => label.test(index.buildingLabel(bl.resourceId) ?? ''));
        if (b && inText.test(text)) buildingId = b.resourceId;
      }
      const candidates = pack.units.filter(
        (u) => index.chainOfUnit(u.resourceId)[2] === propertyId,
      );
      const unit = candidates.find((u) => {
        const num = str(asRec(u.profile).unitNumber);
        return (
          (num &&
            /^top\s/i.test(num) &&
            new RegExp(`\\b${num.replace(/\s+/g, '\\s*')}\\b(?!\\d)`, 'i').test(text)) ||
          text.includes(u.profile.name)
        );
      });
      if (unit) {
        unitId = unit.resourceId;
        buildingId = index.chainOfUnit(unit.resourceId)[1] ?? buildingId;
      }
    }
    emailResolution.set(e.id, { propertyId, buildingId, unitId });
    return staged<Insert<typeof emails>>(
      {
        id: e.id,
        receivedAt: new Date(e.receivedAt),
        fromName: e.from.name,
        fromEmail: e.from.email,
        subject: e.subject,
        body: e.body,
        read: r.read === true,
        mailbox: e.mailbox,
        resolvedPropertyId: propertyId,
        resolvedBuildingId: buildingId,
        resolvedUnitId: unitId,
        ordinal: i,
        packRecord: e as Rec,
      },
      'emails.json',
      e.id,
    );
  });

  const situationRows = pack.situations.map((s, i) =>
    staged<Insert<typeof evalSituations>>(
      { id: s.id, title: s.title, ordinal: i, packRecord: s as Rec },
      'situations.json',
      s.id,
    ),
  );

  return {
    properties: propertyRows,
    units: unitRows,
    unitEquipment: equipmentRows,
    guests: [...guestRows.values()],
    reservations: reservationRows,
    conversations: conversationRows,
    conversationTurns: turnRows,
    contacts: [...contactRows.values()],
    propertyContacts: propertyContactRows,
    workOrders: workOrderRows,
    workOrderAssignees: assigneeRows,
    devices: deviceRows,
    knowledgeArticles: articleRows,
    knowledgeRevisions: revisionRows,
    knowledgeLinks: linkRows,
    emails: emailRows,
    evalSituations: situationRows,
    lookup: {
      guestIdOfReservation,
      contactIdByName,
      contactNodes,
      emailResolution,
      freshness,
      wifiSecretIdOfUnit: options.wifiSecretIdOfUnit,
    },
  };
};
