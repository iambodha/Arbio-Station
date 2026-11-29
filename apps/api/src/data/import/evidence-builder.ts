import { placeholderPattern } from '../../db/access-secrets.js';
import type {
  evidence,
  historicalResolutions,
  StoredRedaction,
  StoredSourceContent,
  sources,
} from '../../db/evidence-schema.js';
import { contentHash, evidenceIdOf, sourceIdOf } from './ids.js';
import type { PackIndex } from './pack-index.js';
import type { ArbioPack } from './pack-types.js';
import { forEachString } from './scrub.js';
import type { OperationalRows, Staged } from './transform.js';

/**
 * Sources + evidence (D-005, D-011, D-013, D-016) and the seed of historical resolutions (D-006),
 * built from the scrubbed pack. A source is one original record version (its viewer content is
 * prebuilt, redacted); evidence rows are the retrievable spans/fields of it, each with its own
 * visibility, anchors (ids it relates to, expanded up the hierarchy) and FTS vector.
 *
 * Visibility: guest = the guest of the linked stay may see it (own conversation, guest FAQs,
 * house rules, check-in steps with placeholders); staff = internal (notes, jobs, e-mails,
 * contacts, devices, reservations); restricted = owner finances / identity (not produced from
 * the pack today; supported by the filters). Secret values never become evidence (SEC-005).
 */

type Insert<T extends { $inferInsert: unknown }> = Omit<
  T['$inferInsert'],
  'tenantId' | 'createdAt' | 'sourceLineage'
>;
type SourceRow = Insert<typeof sources>;
type EvidenceRow = Insert<typeof evidence>;
type ResolutionRow = Insert<typeof historicalResolutions>;

type Visibility = 'guest' | 'staff' | 'restricted';

interface ChunkSpec {
  readonly path: string;
  readonly text: string;
  readonly startOffset?: number | null;
  readonly endOffset?: number | null;
  readonly title?: string;
  readonly visibility?: Visibility;
  readonly sourceType?: string;
  readonly sourceTimestamp?: Date | null;
  readonly verifiedOutcome?: boolean | null;
  readonly extraAnchors?: readonly string[];
  /** Ranking authority (D-010): automated templates and routine jobs count less. */
  readonly authority?: number;
}

interface SourceSpec {
  readonly recordTable: string;
  readonly recordId: string;
  readonly file: string | null;
  readonly sourceType: string;
  readonly title: string;
  readonly visibility: Visibility;
  readonly aiEligible?: boolean;
  readonly externalRef: string | null;
  readonly version?: number;
  readonly effectiveFrom?: Date | null;
  readonly effectiveUntil?: Date | null;
  readonly freshnessState?: 'current' | 'stale_suspected' | 'superseded';
  readonly sourceTimestamp: Date | null;
  readonly reservationId?: string | null;
  readonly unitIds?: readonly string[];
  readonly anchorIds: readonly string[];
  readonly content: StoredSourceContent;
  readonly extraRedactions?: readonly StoredRedaction[];
  readonly chunks: readonly ChunkSpec[];
}

export interface EvidenceRows {
  readonly sources: Staged<SourceRow>[];
  readonly evidence: Staged<EvidenceRow>[];
  readonly historicalResolutions: Staged<ResolutionRow>[];
}

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec => (v !== null && typeof v === 'object' ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const uniq = (ids: readonly (string | null | undefined)[]): string[] => [
  ...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0)),
];
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const field = (label: string, value: unknown) => {
  const v =
    value === null || value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);
  return v.length > 0 ? [{ label, value: clip(v, 5000) }] : [];
};

const hasPlaceholder = (text: string) => placeholderPattern().test(text);

/** Paths of the content that carry a secret placeholder (EvidenceSource.redactions). */
const secretRedactions = (content: StoredSourceContent): StoredRedaction[] => {
  const out: StoredRedaction[] = [];
  forEachString(content, (text, path) => {
    if (hasPlaceholder(text)) out.push({ path, reason: 'secret' });
  });
  return out;
};

/** Paragraph chunks of a markdown/plain text with offsets. */
const paragraphs = (text: string): { text: string; start: number; end: number }[] => {
  const out: { text: string; start: number; end: number }[] = [];
  const re = /[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g;
  for (const m of text.matchAll(re)) {
    const t = m[0].trim();
    if (t.length === 0) continue;
    const start = (m.index ?? 0) + m[0].indexOf(t);
    out.push({ text: t, start, end: start + t.length });
  }
  return out;
};

const PROBLEM_RULES: readonly (readonly [string, RegExp, string])[] = [
  ['heating_hot_water', /heat|boiler|therme|radiator|f\.28|hot water|heizung/i, 'heating'],
  ['access', /lock|keypad|battery|key ?box|door code/i, 'smart lock'],
  ['internet', /router|wifi|wi-fi|internet|wlan/i, 'router'],
  ['mould_damp', /mould|mold|damp|dehumidif|schimmel/i, 'bathroom'],
  ['pests', /pest|bed ?bug|bites|insect/i, 'bed'],
  ['equipment', /washing machine|dryer|dishwasher|fridge|oven|appliance/i, 'appliance'],
  ['water', /drain|leak|shower|tap|toilet/i, 'drain'],
  ['safety', /smoke|detector|fire/i, 'smoke detector'],
  ['power', /power|fuse|electric/i, 'power'],
  ['cleaning', /clean/i, 'cleaning'],
];

export const problemOf = (text: string): { category: string; objectLabel: string | null } => {
  for (const [category, re, label] of PROBLEM_RULES)
    if (re.test(text)) return { category, objectLabel: label };
  return { category: 'other', objectLabel: null };
};

const NOT_RESOLVED =
  /part ordered|waiting for|out of order|not fixed|still broken|delivery date unknown/i;

export interface BuildEvidenceOptions {
  readonly tenantId: string;
  readonly snapshotAt: Date;
}

export const buildEvidence = (
  pack: ArbioPack,
  index: PackIndex,
  ops: OperationalRows,
  options: BuildEvidenceOptions,
): EvidenceRows => {
  const { tenantId, snapshotAt } = options;
  const { ds } = index;
  const { guestIdOfReservation, contactIdByName, contactNodes, emailResolution, freshness } =
    ops.lookup;
  const specs: SourceSpec[] = [];

  const unitAnchors = (unitId: string) => [...index.chainOfUnit(unitId)];
  const reservationAnchors = (reservationId: string) => {
    const unitId = index.unitOfReservation(reservationId);
    return uniq([
      reservationId,
      guestIdOfReservation.get(reservationId),
      ...(unitId ? unitAnchors(unitId) : []),
    ]);
  };
  const cityIdByName = new Map(
    pack.propertyLayers
      .filter((l) => l.layer === 'city')
      .map((l) => [(l.city ?? '').toLowerCase(), l.resourceId]),
  );

  // Conversations: one source, one evidence per message (guest-visible: the guest's own thread).
  for (const c of pack.conversations) {
    const unitId = index.unitOfReservation(c.reservationResourceId);
    const r = ds.reservation(c.reservationResourceId);
    const first = c.messages[0]?.date.slice(0, 10) ?? '';
    const title = `Conversation (${c.type}) · ${unitId ? index.unitName(unitId) : (r?.listingName ?? 'stay')} · ${first}`;
    const author = (m: (typeof c.messages)[number]) =>
      m.isIncoming
        ? 'guest'
        : m.sentBy === 'Auto-reply'
          ? 'agent'
          : m.isAutomation
            ? 'system'
            : 'staff';
    specs.push({
      recordTable: 'conversations',
      recordId: c.id,
      file: 'conversations.json',
      sourceType: 'conversation',
      title,
      visibility: 'guest',
      externalRef: c.id,
      sourceTimestamp: new Date(
        str(asRec(c).latestActivityAt) ?? c.messages[c.messages.length - 1]?.date ?? snapshotAt,
      ),
      reservationId: c.reservationResourceId,
      unitIds: unitId ? [unitId] : [],
      anchorIds: reservationAnchors(c.reservationResourceId),
      content: {
        format: 'messages',
        messages: c.messages.map((m) => ({
          at: new Date(m.date).toISOString(),
          author: author(m),
          authorName: m.isIncoming ? null : m.sentBy,
          text: clip(m.body, 20_000),
        })),
      },
      extraRedactions: [{ path: '/recipientEmail', reason: 'pii' }],
      chunks: c.messages.map((m, i) => {
        const attachments = arr(asRec(m).attachments)
          .map((a) => str(asRec(a).description))
          .filter(Boolean);
        const text =
          attachments.length > 0 ? `${m.body}\n[photo: ${attachments.join('; ')}]` : m.body;
        return {
          path: `/messages/${i}/body`,
          text,
          startOffset: 0,
          endOffset: m.body.length,
          sourceType: 'message',
          sourceTimestamp: new Date(m.date),
          authority: m.isAutomation ? (m.sentBy === 'Auto-reply' ? 0.8 : 0.5) : 1,
        };
      }),
    });
  }

  // Work orders (cleaning + repairs).
  for (const j of pack.jobs) {
    const unitName = index.unitName(j.unitResourceId);
    const assigneeIds = j.assignees.map((a) => contactIdByName.get(a));
    const sourceType = j.department === 'housekeeping' ? 'cleaning_job' : 'repair_job';
    const when = j.finishedAt
      ? `finished ${j.finishedAt.slice(0, 16)}`
      : j.scheduledDate
        ? `scheduled ${j.scheduledDate} ${j.scheduledTime ?? ''}`.trim()
        : 'not scheduled';
    const text = [
      `${j.name} (${j.department}, ${j.statusName}, ${when}).`,
      j.assignees.length > 0 ? `Assigned: ${j.assignees.join(', ')}.` : '',
      j.notes ?? '',
    ]
      .filter(Boolean)
      .join(' ');
    specs.push({
      recordTable: 'work_orders',
      recordId: String(j.jobId),
      file: 'cleaning_and_repairs.json',
      sourceType,
      title: `${j.name} · ${unitName} (#${j.jobId})`,
      visibility: 'staff',
      externalRef: String(j.jobId),
      sourceTimestamp: j.finishedAt
        ? new Date(j.finishedAt)
        : j.scheduledDate
          ? new Date(`${j.scheduledDate}T12:00:00Z`)
          : null,
      reservationId: j.reservationResourceId,
      unitIds: [j.unitResourceId],
      anchorIds: uniq([
        ...(j.reservationResourceId
          ? reservationAnchors(j.reservationResourceId)
          : unitAnchors(j.unitResourceId)),
        ...assigneeIds,
      ]),
      content: {
        format: 'record',
        fields: [
          ...field('Job', `#${j.jobId} ${j.name}`),
          ...field('Unit', unitName),
          ...field('Department', j.department),
          ...field('Status', j.statusName),
          ...field(
            'Scheduled',
            j.scheduledDate ? `${j.scheduledDate} ${j.scheduledTime ?? ''}`.trim() : null,
          ),
          ...field('Finished', j.finishedAt),
          ...field('Assignees', j.assignees.join(', ')),
          ...field('Notes', j.notes),
        ],
      },
      chunks: [{ path: '', text, authority: /^departure clean/i.test(j.name) ? 0.7 : 1 }],
    });
  }

  // Knowledge: paragraph chunks of the current revision (freshness + ai eligibility carried).
  for (const k of pack.knowledge) {
    const art = ops.knowledgeArticles.find((a) => a.values.id === k.resourceId)?.values;
    const f = freshness.get(k.resourceId);
    const rev = k.latestRevision;
    const ids = k.links.map((l) => l.resourceId);
    specs.push({
      recordTable: 'knowledge_articles',
      recordId: k.resourceId,
      file: 'knowledge.json',
      sourceType: 'knowledge_article',
      title: rev.title,
      visibility: (art?.visibility as Visibility | undefined) ?? 'staff',
      aiEligible: k.aiEligible,
      externalRef: k.resourceId,
      version: rev.revision,
      effectiveFrom: new Date(rev.createdAt),
      effectiveUntil: f?.effectiveUntil ?? null,
      freshnessState: f?.state ?? 'current',
      sourceTimestamp: new Date(rev.createdAt),
      unitIds: ids.filter((id) => id.startsWith('unt-')),
      anchorIds: uniq(ids.flatMap((id) => index.chainOfNode(id))),
      content: { format: 'text', text: rev.bodyMarkdown },
      chunks: paragraphs(rev.bodyMarkdown).map((p, i) => ({
        path: `/latestRevision/bodyMarkdown#${i}`,
        text: p.text,
        startOffset: p.start,
        endOffset: p.end,
      })),
    });
  }

  // Ops mailbox.
  for (const e of pack.emails) {
    const res = emailResolution.get(e.id);
    const sender = contactIdByName.get(e.from.name);
    const scope = res?.unitId ?? res?.buildingId ?? res?.propertyId ?? null;
    specs.push({
      recordTable: 'emails',
      recordId: e.id,
      file: 'emails.json',
      sourceType: 'email',
      title: clip(`${e.subject} (from ${e.from.name})`, 300),
      visibility: 'staff',
      externalRef: e.id,
      sourceTimestamp: new Date(e.receivedAt),
      unitIds: res?.unitId ? [res.unitId] : [],
      anchorIds: uniq([...(scope ? index.chainOfNode(scope) : []), sender]),
      content: { format: 'text', text: `Subject: ${e.subject}\nFrom: ${e.from.name}\n\n${e.body}` },
      extraRedactions: [{ path: '/from/email', reason: 'pii' }],
      chunks: [{ path: '/body', text: e.body, startOffset: 0, endOffset: e.body.length }],
    });
  }

  // Units: notes / technical / equipment (staff), profile / stay times / SSID / FAQs / check-in steps (guest).
  for (const u of pack.units) {
    const profile = asRec(u.profile);
    const anchors = unitAnchors(u.resourceId);
    const technical = asRec(u.profile.technical);
    const facilities = asRec(u.profile.facilities);
    const kv = (o: Rec) =>
      Object.entries(o)
        .filter(([, v]) => typeof v === 'string' && v.length > 0)
        .map(([k, v]) => `${k}: ${v as string}`)
        .join('. ');
    const steps = arr(u.accessInfo?.checkInSteps).map((s) => {
      const st = asRec(s);
      const methods = arr(st.accessMethods)
        .map((m) => str(asRec(m).instructions))
        .filter(Boolean)
        .join(' ');
      return `${str(st.name) ?? 'Step'}: ${methods}`;
    });
    const sampleStay = ds.reservationsForUnit(u.resourceId)[0];
    const checkInTime = str(asRec(u.houseRules).checkInTime) ?? sampleStay?.checkInTime ?? null;
    const checkOutTime = str(asRec(u.houseRules).checkOutTime) ?? sampleStay?.checkOutTime ?? null;
    const stayTimesText = [
      checkInTime ? `Check-in time: from ${checkInTime}.` : '',
      checkOutTime ? `Check-out time: until ${checkOutTime}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    const ssid = str(asRec(profile.wifiDetails).ssid);
    const unitParking = str(asRec(asRec(u.accessInfo).parking).instructions);

    const candidateGuestChunks: ChunkSpec[] = [
      {
        path: '/profile',
        title: `${u.profile.name}: apartment profile`,
        text: [
          `${u.profile.name} (${u.profile.unitType}, max occupancy ${u.maxOccupancy}, bedrooms ${u.bedrooms}, max pets ${u.maxPetsAllowed}).`,
          u.profile.locationInBuilding ? `Location: ${u.profile.locationInBuilding}.` : '',
          str(profile.headline) ?? '',
          str(profile.description) ?? '',
          kv(facilities),
        ]
          .filter(Boolean)
          .join(' ')
          .trim(),
        visibility: 'guest',
      },
    ];
    if (stayTimesText) {
      candidateGuestChunks.push({
        path: '/stayTimes',
        title: `${u.profile.name}: check-in and check-out times`,
        text: stayTimesText,
        visibility: 'guest',
      });
    }
    if (ssid) {
      candidateGuestChunks.push({
        path: '/profile/wifiDetails/ssid',
        title: `${u.profile.name}: Wi-Fi network`,
        text: `Wi-Fi (wifi / WLAN / internet) network name (SSID): ${ssid}`,
        visibility: 'guest',
      });
    }
    arr(u.operationalInfo?.faqs).forEach((f, i) => {
      const fr = asRec(f);
      if (str(fr.category) === 'internal') return;
      candidateGuestChunks.push({
        path: `/operationalInfo/faqs/${i}`,
        text: `${str(fr.title) ?? ''}: ${str(fr.description) ?? ''}`,
        title: `${u.profile.name}: ${str(fr.title) ?? 'FAQ'}`,
        visibility: 'guest',
      });
    });
    if (steps.length > 0) {
      candidateGuestChunks.push({
        path: '/accessInfo/checkInSteps',
        text: steps.join('\n'),
        title: `${u.profile.name}: check-in steps`,
        visibility: 'guest',
      });
    }
    if (unitParking) {
      candidateGuestChunks.push({
        path: '/accessInfo/parking',
        text: unitParking,
        title: `${u.profile.name}: parking`,
        visibility: 'guest',
      });
    }

    // Never emit any chunk bearing a secret placeholder (door code, lockbox PIN, Wi-Fi password) under units_guest.
    const guestChunks = candidateGuestChunks.filter((c) => !hasPlaceholder(c.text));
    const leakedToStaff = candidateGuestChunks
      .filter((c) => hasPlaceholder(c.text))
      .map(({ visibility: _v, ...rest }) => rest);

    if (guestChunks.length > 0) {
      specs.push({
        recordTable: 'units_guest',
        recordId: u.resourceId,
        file: 'units.json',
        sourceType: 'unit',
        title: `${u.profile.name}: guest guide`,
        visibility: 'guest',
        aiEligible: true,
        externalRef: u.resourceId,
        sourceTimestamp: null,
        unitIds: [u.resourceId],
        anchorIds: anchors,
        content: {
          format: 'record',
          fields: [
            ...field('Name', u.profile.name),
            ...field('Type', u.profile.unitType),
            ...field('Location', u.profile.locationInBuilding),
            ...field('Max occupancy', u.maxOccupancy),
            ...field('Bedrooms', u.bedrooms),
            ...field('Pets allowed', u.maxPetsAllowed),
            ...field('Check-in / check-out', stayTimesText || null),
            ...field('Facilities', kv(facilities)),
            ...(ssid && !hasPlaceholder(ssid) ? field('Wifi network', ssid) : []),
            ...guestChunks
              .filter(
                (c) =>
                  c.path.startsWith('/operationalInfo/faqs/') || c.path.startsWith('/accessInfo/'),
              )
              .map((c) => ({ label: c.title ?? c.path, value: clip(c.text, 5000) })),
          ],
        },
        chunks: guestChunks,
      });
    }

    const staffChunks: ChunkSpec[] = [...leakedToStaff];
    if (u.operationalInfo?.notes)
      staffChunks.push({ path: '/operationalInfo/notes', text: u.operationalInfo.notes });
    if (str(asRec(u.operationalInfo).checkInHints))
      staffChunks.push({
        path: '/operationalInfo/checkInHints',
        text: str(asRec(u.operationalInfo).checkInHints) as string,
      });
    if (kv(technical))
      staffChunks.push({
        path: '/profile/technical',
        text: `${u.profile.name} technical: ${kv(technical)}`,
      });
    u.equipmentAndAmenities.forEach((e, i) => {
      const er = asRec(e);
      staffChunks.push({
        path: `/equipmentAndAmenities/${i}`,
        title: `${u.profile.name}: ${e.name}`,
        text: [
          `${e.name} (${e.type}), status ${e.status}${e.statusNote ? `: ${e.statusNote}` : ''}.`,
          e.location ? `Location: ${e.location}.` : '',
          str(er.brand) || str(er.model)
            ? `${`${str(er.brand) ?? ''} ${str(er.model) ?? ''}`.trim()}.`
            : '',
          str(er.description) ?? '',
          str(er.notes) ?? '',
        ]
          .filter(Boolean)
          .join(' '),
        extraAnchors: [e.resourceId],
      });
    });
    specs.push({
      recordTable: 'units',
      recordId: u.resourceId,
      file: 'units.json',
      sourceType: 'unit',
      title: u.profile.name,
      visibility: 'staff',
      externalRef: u.resourceId,
      sourceTimestamp: str(asRec(u).updatedAt) ? new Date(str(asRec(u).updatedAt) as string) : null,
      unitIds: [u.resourceId],
      anchorIds: anchors,
      content: {
        format: 'record',
        fields: [
          ...field('Name', u.profile.name),
          ...field('Listing', u.idReference),
          ...field('Type', u.profile.unitType),
          ...field('Location', u.profile.locationInBuilding),
          ...field('Max occupancy', u.maxOccupancy),
          ...field('Bedrooms', u.bedrooms),
          ...field('Pets allowed', u.maxPetsAllowed),
          ...field('Facilities', kv(facilities)),
          ...field('Technical', kv(technical)),
          ...field('Wifi network', ssid),
          ...field('Wifi password', str(asRec(profile.wifiDetails).password)),
          ...field('Operational notes', u.operationalInfo?.notes),
          ...field(
            'Equipment',
            u.equipmentAndAmenities.map((e) => `${e.name} (${e.status})`).join(', '),
          ),
        ],
      },
      chunks: staffChunks,
    });
  }

  // Property layers: notes / hints (staff); house rules, FAQs, access steps, parking (guest).
  for (const l of pack.propertyLayers) {
    const op = asRec(l.operationalInfo);
    const name = index.nodeName(l.resourceId);
    const chunks: ChunkSpec[] = [];
    if (str(op.notes))
      chunks.push({ path: '/operationalInfo/notes', text: str(op.notes) as string });
    if (str(op.checkInHints))
      chunks.push({ path: '/operationalInfo/checkInHints', text: str(op.checkInHints) as string });
    arr(op.faqs).forEach((f, i) => {
      const fr = asRec(f);
      chunks.push({
        path: `/operationalInfo/faqs/${i}`,
        text: `${str(fr.title) ?? ''}: ${str(fr.description) ?? ''}`,
        title: `${name}: ${str(fr.title) ?? 'FAQ'}`,
        visibility: 'guest',
      });
    });
    const rules = asRec(l.houseRules);
    const ruleLines = Object.entries(rules).flatMap(([k, v]) =>
      typeof v === 'string'
        ? [`${k}: ${v}`]
        : Array.isArray(v)
          ? v.map((x) =>
              `${k}: ${str(asRec(x).name) ?? ''} ${str(asRec(x).description) ?? ''}`.trim(),
            )
          : v && typeof v === 'object'
            ? [
                `${k}: ${Object.values(v as Rec)
                  .filter((x) => typeof x === 'string')
                  .join(' ')}`,
              ]
            : [],
    );
    if (ruleLines.length > 0)
      chunks.push({
        path: '/houseRules',
        text: ruleLines.join('\n'),
        title: `${name}: house rules`,
        visibility: 'guest',
      });
    const steps = arr(l.accessInfo?.checkInSteps).map((s) => {
      const st = asRec(s);
      return `${str(st.name) ?? 'Step'}: ${arr(st.accessMethods)
        .map((m) => str(asRec(m).instructions))
        .filter(Boolean)
        .join(' ')}`;
    });
    if (steps.length > 0)
      chunks.push({
        path: '/accessInfo/checkInSteps',
        text: steps.join('\n'),
        title: `${name}: check-in steps`,
        visibility: 'guest',
      });
    const parking = asRec(asRec(l.accessInfo).parking);
    if (str(parking.instructions))
      chunks.push({
        path: '/accessInfo/parking',
        text: str(parking.instructions) as string,
        title: `${name}: parking`,
        visibility: 'guest',
      });
    const elevator = asRec(asRec(asRec(l).otherDetails).elevator);
    if (str(elevator.instructions))
      chunks.push({
        path: '/otherDetails/elevator',
        text: str(elevator.instructions) as string,
        title: `${name}: lift`,
        visibility: 'guest',
      });
    if (chunks.length === 0) continue;
    const guestChunks = chunks.filter((c) => c.visibility === 'guest' && !hasPlaceholder(c.text));
    const staffChunks = chunks
      .filter((c) => c.visibility !== 'guest' || hasPlaceholder(c.text))
      .map(({ visibility: _v, ...rest }) => rest);
    if (guestChunks.length > 0) {
      specs.push({
        recordTable: 'properties_guest',
        recordId: l.resourceId,
        file: 'properties.json',
        sourceType: 'property',
        title: `${name}: guest guide`,
        visibility: 'guest',
        aiEligible: true,
        externalRef: l.resourceId,
        sourceTimestamp: null,
        anchorIds: index.chainOfNode(l.resourceId),
        content: {
          format: 'record',
          fields: guestChunks.map((c) => ({ label: c.title ?? c.path, value: clip(c.text, 5000) })),
        },
        chunks: guestChunks,
      });
    }
    specs.push({
      recordTable: 'properties',
      recordId: l.resourceId,
      file: 'properties.json',
      sourceType: 'property',
      title: name,
      visibility: 'staff',
      externalRef: l.resourceId,
      sourceTimestamp: null,
      anchorIds: index.chainOfNode(l.resourceId),
      content: {
        format: 'record',
        fields: [
          ...field('Name', name),
          ...field('Layer', l.layer),
          ...field('Address', str(asRec(asRec(l.profile).address).fullAddress)),
          ...field('Operational notes', str(op.notes)),
          ...field('Check-in hints', str(op.checkInHints)),
          ...field('House rules', ruleLines.join('\n')),
          ...field('Check-in steps', steps.join('\n')),
        ],
      },
      extraRedactions:
        arr(l.pointOfContacts).length > 0 ? [{ path: '/pointOfContacts', reason: 'pii' }] : [],
      chunks: staffChunks,
    });
  }

  // Contacts (no phone numbers / e-mail addresses in excerpts).
  const buildingsWorkedIn = new Map<string, Set<string>>();
  for (const j of pack.jobs) {
    const b = index.chainOfUnit(j.unitResourceId)[1];
    for (const a of j.assignees) {
      const id = contactIdByName.get(a);
      if (id && b) buildingsWorkedIn.set(id, new Set([...(buildingsWorkedIn.get(id) ?? []), b]));
    }
  }
  for (const c of ops.contacts) {
    const v = c.values;
    const nodes = contactNodes.get(v.id) ?? [];
    const text = [
      `${v.name} (${v.kind}${v.company ? `, ${v.company}` : ''}).`,
      v.description ?? '',
      v.availabilityText ? `Availability: ${v.availabilityText}.` : '',
      v.city ? `City: ${v.city}.` : '',
      (v.languages ?? []).length > 0 ? `Languages: ${(v.languages ?? []).join(', ')}.` : '',
      (v.capabilities ?? []).length > 0
        ? `Capabilities: ${(v.capabilities ?? []).join(', ')}.`
        : '',
      nodes.length > 0 ? `Responsible for: ${nodes.map((n) => index.nodeName(n)).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    specs.push({
      recordTable: 'contacts',
      recordId: v.id,
      file: c.file,
      sourceType: 'contact',
      title: v.name,
      visibility: 'staff',
      externalRef: v.id,
      sourceTimestamp: null,
      anchorIds: uniq([
        v.id,
        ...nodes.flatMap((n) => index.chainOfNode(n)),
        ...(buildingsWorkedIn.get(v.id) ?? []),
        v.city ? cityIdByName.get(v.city.toLowerCase()) : null,
      ]),
      content: {
        format: 'record',
        fields: [
          ...field('Name', v.name),
          ...field('Kind', v.kind),
          ...field('Company', v.company),
          ...field('Description', v.description),
          ...field('Availability', v.availabilityText),
          ...field('City', v.city),
          ...field('Languages', (v.languages ?? []).join(', ')),
          ...field('Capabilities', (v.capabilities ?? []).join(', ')),
          ...field('Reliability', v.reliability),
        ],
      },
      extraRedactions: (v.channels ?? []).length > 0 ? [{ path: '/contacts', reason: 'pii' }] : [],
      chunks: [{ path: '', text }],
    });
  }

  // Devices (no codes).
  for (const d of ops.devices) {
    const v = d.values;
    const text = `${v.name} (${v.provider} ${v.deviceType}), status ${v.status}${
      v.batteryLevel !== null && v.batteryLevel !== undefined ? `, battery ${v.batteryLevel}%` : ''
    }${v.lockState ? `, ${v.lockState}` : ''}, last seen ${v.lastSeenAt instanceof Date ? v.lastSeenAt.toISOString() : ''}.`;
    specs.push({
      recordTable: 'devices',
      recordId: v.id,
      file: 'smart_locks.json',
      sourceType: 'device',
      title: v.name,
      visibility: 'staff',
      externalRef: v.id,
      sourceTimestamp: v.lastSeenAt instanceof Date ? v.lastSeenAt : null,
      unitIds: [...(v.servedUnitIds ?? [])],
      anchorIds: uniq([
        v.id,
        ...(v.nodeIds ?? []).flatMap((n) => index.chainOfNode(n)),
        ...(v.servedUnitIds ?? []),
      ]),
      content: {
        format: 'record',
        fields: [
          ...field('Name', v.name),
          ...field('Provider', v.provider),
          ...field('Type', v.deviceType),
          ...field('Status', v.status),
          ...field('Battery', v.batteryLevel === null ? null : `${v.batteryLevel}%`),
          ...field('Lock state', v.lockState),
          ...field('Last seen', v.lastSeenAt),
          ...field('Serves', (v.servedUnitIds ?? []).map((u) => index.unitName(u)).join(', ')),
        ],
      },
      chunks: [{ path: '', text }],
    });
  }

  // Reservations (staff; no guest PII in title/excerpt).
  for (const r of pack.reservations) {
    const unitName = index.unitName(r.unitResourceId);
    const c = r.guest.composition;
    const party = `${c.adults} adults, ${c.children} children, ${c.infants} infants, ${c.pets} pets`;
    const text = [
      `Reservation ${r.channelName} for ${unitName}, ${r.arrivalDate} ${r.checkInTime} to ${r.departureDate} ${r.checkOutTime}.`,
      `Party: ${party}. State: ${r.lifecycleState}, payment ${r.paymentState} (${r.totalPaid}/${r.totalPrice} ${r.pricing.currency}).`,
      r.operationalData?.guestNotes ? `Guest notes: ${r.operationalData.guestNotes}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    specs.push({
      recordTable: 'reservations',
      recordId: r.resourceId,
      file: 'reservations.json',
      sourceType: 'reservation',
      title: `Reservation ${r.channelName} · ${unitName} · ${r.arrivalDate}–${r.departureDate}`,
      visibility: 'staff',
      externalRef: r.resourceId,
      sourceTimestamp: new Date(r.reservationCreatedAt),
      reservationId: r.resourceId,
      unitIds: [r.unitResourceId],
      anchorIds: reservationAnchors(r.resourceId),
      content: {
        format: 'record',
        fields: [
          ...field('Unit', unitName),
          ...field('Channel', r.channelName),
          ...field('Arrival', `${r.arrivalDate} ${r.checkInTime}`),
          ...field('Departure', `${r.departureDate} ${r.checkOutTime}`),
          ...field('Party', party),
          ...field('Lifecycle', r.lifecycleState),
          ...field(
            'Payment',
            `${r.paymentState} (${r.totalPaid}/${r.totalPrice} ${r.pricing.currency})`,
          ),
          ...field('Guest notes', r.operationalData?.guestNotes),
          ...field('Invoice to', r.operationalData?.invoiceTo),
        ],
      },
      extraRedactions: [{ path: '/guest', reason: 'pii' }],
      chunks: [{ path: '', text }],
    });
  }

  // Historical resolutions seeded from repair / extra-cleaning work orders (D-006).
  const resolutions: Staged<ResolutionRow>[] = [];
  for (const j of pack.jobs) {
    const isRepair = j.department === 'maintenance' || /extra|reclean|deep/i.test(j.name);
    if (!isRepair || j.status !== 'finished' || !j.finishedAt) continue;
    const id = `hr-wo-${j.jobId}`;
    const chain = index.chainOfUnit(j.unitResourceId);
    const { category, objectLabel } = problemOf(`${j.name} ${j.notes ?? ''}`);
    const notResolved = NOT_RESOLVED.test(j.notes ?? '');
    const contactIds = uniq(j.assignees.map((a) => contactIdByName.get(a)));
    const attempted = [
      `Work order #${j.jobId}: ${j.name}${j.assignees.length ? ` (${j.assignees.join(', ')})` : ''}`,
    ];
    const summary = `${j.name}. ${j.notes ?? 'Finished without notes.'}`;
    const sourceId = sourceIdOf(tenantId, 'historical_resolutions', id);
    resolutions.push({
      values: {
        id,
        resolutionId: null,
        caseId: null,
        problemId: null,
        category,
        objectLabel,
        symptom: j.name,
        problemSignature: `${category}:${objectLabel ?? 'unknown'}:${j.name}`,
        summary,
        outcome: notResolved ? 'not_resolved' : 'resolved',
        verified: !notResolved,
        verificationMethod: 'provider_confirmation',
        attemptedActions: attempted,
        attemptedActionsText: attempted.join(' '),
        occurredAt: new Date(j.finishedAt),
        timeToResolveMinutes: null,
        costMinor: null,
        costCurrency: null,
        reservationId: j.reservationResourceId,
        unitId: j.unitResourceId,
        buildingId: chain[1] ?? null,
        propertyId: chain[2] ?? null,
        deviceId: null,
        contactIds,
        workOrderId: String(j.jobId),
        sourceId,
      },
      file: 'cleaning_and_repairs.json',
      recordId: String(j.jobId),
      path: null,
    });
    specs.push({
      recordTable: 'historical_resolutions',
      recordId: id,
      file: 'cleaning_and_repairs.json',
      sourceType: 'resolution',
      title: `Past fix: ${j.name} · ${index.unitName(j.unitResourceId)}`,
      visibility: 'staff',
      externalRef: String(j.jobId),
      sourceTimestamp: new Date(j.finishedAt),
      reservationId: j.reservationResourceId,
      unitIds: [j.unitResourceId],
      anchorIds: uniq([
        ...(j.reservationResourceId
          ? reservationAnchors(j.reservationResourceId)
          : unitAnchors(j.unitResourceId)),
        ...contactIds,
      ]),
      content: {
        format: 'record',
        fields: [
          ...field('Problem', `${category} · ${objectLabel ?? 'unknown'}`),
          ...field('Symptom', j.name),
          ...field('Outcome', notResolved ? 'not resolved (follow-up pending)' : 'resolved'),
          ...field('Verified by', 'provider confirmation (work order closed)'),
          ...field('Attempted', attempted.join('\n')),
          ...field('Notes', j.notes),
        ],
      },
      chunks: [{ path: '', text: summary, verifiedOutcome: !notResolved }],
    });
  }

  // Materialise rows.
  const sourceRows: Staged<SourceRow>[] = [];
  const evidenceRows: Staged<EvidenceRow>[] = [];
  for (const s of specs) {
    const id = sourceIdOf(tenantId, s.recordTable, s.recordId);
    const redactions = [...secretRedactions(s.content), ...(s.extraRedactions ?? [])];
    const freshnessState = s.freshnessState ?? 'current';
    const aiEligible = s.aiEligible ?? true;
    sourceRows.push({
      values: {
        id,
        sourceType: s.sourceType,
        system: 'arbio_pack',
        externalRef: s.externalRef,
        title: clip(s.title, 300),
        visibility: s.visibility,
        aiEligible,
        version: s.version ?? 1,
        effectiveFrom: s.effectiveFrom ?? null,
        effectiveUntil: s.effectiveUntil ?? null,
        supersededBy: null,
        freshnessState,
        sourceTimestamp: s.sourceTimestamp,
        capturedAt: snapshotAt,
        contentHash: contentHash(s.content),
        recordTable: s.recordTable,
        recordId: s.recordId,
        reservationId: s.reservationId ?? null,
        unitIds: [...(s.unitIds ?? [])],
        anchorIds: [...s.anchorIds],
        content: s.content,
        redactions,
      },
      file: s.file,
      recordId: s.recordId,
      path: null,
    });
    for (const c of s.chunks) {
      if (c.text.trim().length === 0) continue;
      const excerpt = clip(c.text, 4000);
      evidenceRows.push({
        values: {
          id: evidenceIdOf(tenantId, id, c.path),
          sourceId: id,
          sourceType: c.sourceType ?? s.sourceType,
          visibility: c.visibility ?? s.visibility,
          aiEligible,
          freshnessState,
          title: clip(c.title ?? s.title, 300),
          excerpt,
          startOffset: c.startOffset ?? null,
          endOffset: c.endOffset ?? null,
          path: c.path.length > 0 ? c.path : null,
          sourceTimestamp: c.sourceTimestamp ?? s.sourceTimestamp,
          capturedAt: snapshotAt,
          contentHash: contentHash({ excerpt, path: c.path }),
          verifiedOutcome: c.verifiedOutcome ?? null,
          authority: c.authority ?? 1,
          reservationId: s.reservationId ?? null,
          unitIds: [...(s.unitIds ?? [])],
          anchorIds: uniq([...s.anchorIds, ...(c.extraAnchors ?? [])]),
        },
        file: s.file,
        recordId: s.recordId,
        path: c.path || null,
      });
    }
  }
  return { sources: sourceRows, evidence: evidenceRows, historicalResolutions: resolutions };
};
