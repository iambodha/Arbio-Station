import type {
  Actor, AiState, ApprovalCard, CaseCommand, CaseWorkspace, Channel, ConversationTurn, CopilotCommand, CopilotMessage,
  EvidenceSource, NeedsHumanReason, OperationsRow, PlanStep, Priority, SourceRecord, TimelineEvent, TimelineKind, WaitingOn,
} from '../types';

export const ME: Actor = { id: 'stf-ys', name: 'You', initials: 'YS' };
export const FIXTURE_NOW = new Date('2026-11-28T09:30:00+01:00');

/** ISO time `m` minutes from FIXTURE_NOW. */
const rel = (m: number) => new Date(FIXTURE_NOW.getTime() + m * 60_000).toISOString();
/** ISO time at hh:mm Berlin time on `day` (default: fixture day). */
const at = (hhmm: string, day = '2026-11-28') => `${day}T${hhmm}:00+01:00`;

export function commandsFor(row: OperationsRow): CaseCommand[] {
  if (row.aiState === 'paused') return ['handBack', 'release', 'escalate'];
  return row.assignee?.id === ME.id ? ['release', 'escalate', 'takeOver'] : ['claim', 'escalate', 'takeOver'];
}

// ---------------------------------------------------------------- rows (S01–S14 plus variations)

interface Extra { reason?: NeedsHumanReason; pend?: number; who?: boolean; state?: OperationsRow['caseState'] }
const CASE_STATE: Record<AiState, OperationsRow['caseState']> = {
  investigating: 'investigating', acting: 'executing', waiting_external: 'waiting', needs_human: 'needs_human',
  verifying: 'verifying', paused: 'investigating', done: 'resolved',
};
function mkRow(
  id: string, ref: string, title: string, property: string, guest: string | null, priority: Priority, aiState: AiState,
  nextAction: string, waitingOn: WaitingOn, due: number | null, confidence: number, channel: Channel, updatedMinAgo: number, x: Extra = {},
): OperationsRow {
  return {
    caseId: id, ref, title, property, guestInitials: guest, priority, caseState: x.state ?? CASE_STATE[aiState], aiState,
    needsHumanReason: aiState === 'needs_human' ? x.reason ?? 'policy' : null, nextAction, waitingOn,
    dueAt: due === null ? null : rel(due), assignee: x.who ? ME : null, confidence, channel,
    updatedAt: rel(-updatedMinAgo), pendingApprovals: x.pend ?? 0, runtimeMode: 'simulation',
  };
}

const K = 'Kanalblick 1.2', M4 = 'Mitte 4B', M2 = 'Mitte 2A', P = 'Prenzlauer 21', F = 'Friedrichshain 7', X = 'Kreuzberg S1';
export const ROWS: OperationsRow[] = [
  mkRow('cas-lock-battery', 'C-1042', 'Smart-lock battery critical before check-in', K, 'L. M.', 'P1', 'needs_human', 'Approve technician dispatch', 'staff', 24, 0.82, 'iot', 2, { reason: 'policy', pend: 1 }),
  mkRow('cas-heating', 'C-1039', 'Heating down, cold Saturday', M4, 'A. Z.', 'P1', 'needs_human', 'Approve hotel voucher €120', 'staff', 41, 0.74, 'voice', 5, { reason: 'policy', pend: 2, who: true }),
  mkRow('cas-cleaning-conflict', 'C-1044', 'Cleaning overlaps check-in', 'Kanalblick 3.1', 'T. B.', 'P2', 'needs_human', 'Choose: delay check-in or rush clean', 'staff', 95, 0.61, 'system', 8, { reason: 'conflicting_evidence', pend: 2 }),
  mkRow('cas-1031', 'C-1031', 'Mould + child with asthma', M2, 'A. R.', 'P1', 'acting', 'Relocating to unit 3C', 'system', 70, 0.88, 'chat', 1),
  mkRow('cas-1028', 'C-1028', 'Cold shower, flat 21', P, 'S. O.', 'P2', 'waiting_external', 'Plumber confirming ETA', 'vendor', 170, 0.79, 'voice', 12),
  mkRow('cas-1046', 'C-1046', 'Internet down before call', M4, 'D. N.', 'P2', 'investigating', 'Checking router telemetry', 'system', 180, 0.55, 'chat', 1),
  mkRow('cas-1021', 'C-1021', 'Bites in the bed', F, 'M. P.', 'P1', 'verifying', 'Await pest-control report', 'vendor', 300, 0.9, 'email', 40, { who: true }),
  mkRow('cas-1047', 'C-1047', 'Late arrival at studio', X, 'E. H.', 'P3', 'acting', 'Sending self check-in guide', 'guest', null, 0.95, 'chat', 3),
  mkRow('cas-1035', 'C-1035', 'Five friends arrive by car', M4, 'R. V.', 'P3', 'waiting_external', 'Guest choosing parking option', 'guest', null, 0.92, 'chat', 22),
  mkRow('cas-1019', 'C-1019', 'Neighbours called police', X, null, 'P1', 'paused', 'Human handling', 'staff', 10, 0.4, 'phone', 15, { who: true }),
  mkRow('cas-1040', 'C-1040', 'Stay longer, come earlier', K, 'F. G.', 'P3', 'investigating', 'Checking availability', 'system', null, 0.7, 'chat', 6),
  mkRow('cas-1048', 'C-1048', 'Can I bring my dog?', P, 'C. W.', 'P3', 'acting', 'Replying with pet policy', 'guest', null, 0.97, 'chat', 1),
  mkRow('cas-1049', 'C-1049', 'Questions in Italian', M2, 'G. B.', 'P3', 'acting', 'Answering parking + Wi-Fi', 'guest', null, 0.93, 'whatsapp', 2),
  mkRow('cas-1012', 'C-1012', 'An old promise', F, 'K. S.', 'P2', 'needs_human', 'Honour €40 credit from 2025?', 'staff', 240, 0.58, 'email', 60, { reason: 'policy' }),
  mkRow('cas-1050', 'C-1050', 'Can I stay one more week?', K, 'N. T.', 'P2', 'needs_human', 'Approve extension at new rate', 'staff', 200, 0.66, 'chat', 9, { reason: 'guest_request', pend: 1 }),
  mkRow('cas-1051', 'C-1051', 'New booking for Kanalblick 1.2', K, 'H. L.', 'P3', 'investigating', 'Preparing welcome info', 'system', null, 0.81, 'system', 4),
  mkRow('cas-1052', 'C-1052', 'Water leak under the sink', M4, 'O. P.', 'P1', 'needs_human', 'Confirm emergency plumber', 'staff', 15, 0.71, 'voice', 3, { reason: 'safety', pend: 1 }),
  mkRow('cas-1053', 'C-1053', 'Guest locked out', P, 'V. M.', 'P1', 'acting', 'Technician en route', 'vendor', -15, 0.86, 'voice', 6),
  mkRow('cas-1054', 'C-1054', 'Noise complaint, apartment above', M2, 'B. D.', 'P2', 'needs_human', 'Decide on a warning to the neighbour', 'staff', 150, 0.48, 'chat', 18, { reason: 'low_confidence', who: true }),
  mkRow('cas-1055', 'C-1055', 'Broken window latch', F, 'I. S.', 'P3', 'waiting_external', 'Handyman scheduled Tuesday', 'vendor', null, 0.9, 'email', 120),
  mkRow('cas-1056', 'C-1056', 'Extra towels request', X, 'P. J.', 'P3', 'acting', 'Housekeeping notified', 'system', null, 0.96, 'chat', 7),
  mkRow('cas-1057', 'C-1057', 'Parking permit question', K, 'W. A.', 'P3', 'waiting_external', 'Guest sending car plate', 'guest', null, 0.88, 'chat', 35),
  mkRow('cas-1058', 'C-1058', 'Refund request, cleanliness', M4, 'Z. K.', 'P2', 'needs_human', 'Approve €50 partial refund', 'staff', 260, 0.63, 'email', 25, { reason: 'policy', pend: 1 }),
  mkRow('cas-1059', 'C-1059', 'Door sensor offline', P, null, 'P3', 'investigating', 'Checking gateway', 'system', 400, 0.6, 'iot', 50),
  mkRow('cas-1060', 'C-1060', 'Smoke detector chirping', M2, 'U. F.', 'P2', 'acting', 'Technician dispatched', 'vendor', 120, 0.84, 'iot', 14),
  mkRow('cas-1061', 'C-1061', 'Early check-in request', F, 'D. C.', 'P3', 'acting', 'Confirming apartment is ready', 'system', 25, 0.89, 'chat', 4),
  mkRow('cas-1062', 'C-1062', 'Thermostat stuck', X, 'L. N.', 'P2', 'verifying', 'Waiting for temperature to rise', 'system', 180, 0.87, 'iot', 20),
  mkRow('cas-1063', 'C-1063', 'Lost key fob', K, 'Y. R.', 'P2', 'needs_human', 'Reissue fob for €25?', 'staff', 90, 0.52, 'chat', 11, { reason: 'repeated_failure', pend: 1 }),
  mkRow('cas-1064', 'C-1064', 'Wi-Fi password not working', M4, 'Q. H.', 'P3', 'acting', 'Resetting router', 'system', null, 0.91, 'chat', 2),
  mkRow('cas-1065', 'C-1065', 'Late checkout request', P, 'T. G.', 'P3', 'waiting_external', 'Cleaner confirming schedule', 'vendor', null, 0.85, 'chat', 28),
  mkRow('cas-1066', 'C-1066', 'Elevator out of service', M2, 'J. W.', 'P2', 'investigating', 'Contacting building manager', 'vendor', 210, 0.59, 'phone', 30),
  mkRow('cas-1067', 'C-1067', 'Coffee machine broken', F, 'A. M.', 'P3', 'waiting_external', 'Replacement arriving tomorrow', 'vendor', null, 0.93, 'chat', 300),
  mkRow('cas-1068', 'C-1068', 'Guest unwell, needs pharmacy info', X, 'C. D.', 'P2', 'acting', 'Sending nearby pharmacy list', 'system', 100, 0.9, 'chat', 4),
  mkRow('cas-1069', 'C-1069', 'Deposit deduction dispute', K, 'S. F.', 'P2', 'needs_human', 'Review deposit deduction', 'staff', 330, 0.57, 'email', 45, { reason: 'policy', who: true }),
  mkRow('cas-1070', 'C-1070', 'Needs a baby cot', M4, 'M. E.', 'P3', 'acting', 'Delivering cot before 15:00', 'vendor', 140, 0.94, 'chat', 9),
  mkRow('cas-1071', 'C-1071', 'Unrecognised visitor on doorbell camera', M2, null, 'P1', 'needs_human', 'Review doorbell footage', 'staff', 35, 0.45, 'iot', 2, { reason: 'security' }),
  mkRow('cas-1075', 'C-1075', 'Bin collection question', P, 'H. B.', 'P3', 'acting', 'Sending collection calendar', 'system', null, 0.96, 'chat', 8),
  mkRow('cas-1072', 'C-1072', 'Lost sunglasses', X, 'K. H.', 'P3', 'done', 'Closed', null, null, 0.95, 'chat', 600),
  mkRow('cas-1073', 'C-1073', 'Check-in instructions resend', M4, 'O. N.', 'P3', 'done', 'Closed', null, null, 0.97, 'chat', 700),
  mkRow('cas-1074', 'C-1074', 'Gutter vendor no-show', F, 'B. Y.', 'P2', 'done', 'Closed: vendor never arrived', null, null, 0.5, 'email', 900, { state: 'failed' }),
];
const row = (id: string) => ROWS.find(r => r.caseId === id)!;

// ---------------------------------------------------------------- builders for the three full cases

const turn = (id: string, time: string, speaker: ConversationTurn['speaker'], channel: Channel, text: string, original: [string, string] | null = null, day?: string): ConversationTurn =>
  ({ id, at: at(time, day), speaker, channel, text, originalText: original?.[1] ?? null, language: original?.[0] ?? null });
const ev = (id: string, time: string, kind: TimelineKind, tone: TimelineEvent['tone'], label: string, actor: string, detail: string | null = null, t: ConversationTurn | null = null, day?: string): TimelineEvent =>
  ({ id, at: at(time, day), kind, tone, label, actor, detail, turn: t });
const step = (id: string, label: string, status: PlanStep['status'], time: string | null = null, note: string | null = null): PlanStep =>
  ({ id, label, status, at: time && at(time), note });
const src = (id: string, sourceId: string, type: EvidenceSource['type'], title: string, excerpt: string, relevanceReason: string, score: number, recordedAt: string): EvidenceSource =>
  ({ id, sourceId, type, title, excerpt, relevanceReason, score, recordedAt });
const msg = (id: string, role: CopilotMessage['role'], time: string, text: string, steps: string[] = [], draft: string | null = null): CopilotMessage =>
  ({ id, role, text, draft, at: at(time), steps: steps.map(label => ({ label, status: 'done' as const })) });
const card = (c: Partial<ApprovalCard> & Pick<ApprovalCard, 'id' | 'caseId' | 'title' | 'policyReason' | 'impact' | 'riskIfSkipped' | 'evidenceIds' | 'rationale'>): ApprovalCard => ({
  cost: null, eta: null, alternatives: [], expiresAt: null, runtimeMode: 'simulation', status: 'open',
  allowedDecisions: ['approve', 'modify', 'reject'], editableFields: [], outcome: null, lifecycle: 'proposed', ...c,
});
const ws = (r: OperationsRow, w: Omit<CaseWorkspace, 'row' | 'allowedCommands'>): CaseWorkspace => ({ row: r, allowedCommands: commandsFor(r), ...w });

// ---------------------------------------------------------------- case 1: lock battery (mockup content)

const LOCK = 'cas-lock-battery';
const lock = ws(row(LOCK), {
  brief: 'The front-door lock at Kanalblick 1.2 reported 6% battery [E1]. The guest arrives at 16:00 with an infant [E3]. The same lock model failed at 4% three weeks ago and locked a guest out for 40 min [E2]. Station recommends dispatching the on-call technician now to swap the batteries before arrival. The cost is above the €60 auto-approve limit [E5].',
  briefAt: rel(-2),
  context: { unit: 'Unit 4', guestName: 'Lucia M.', reservationRef: 'ARB-30418', stay: 'Check-in today 16:00' },
  plan: [
    step('p1', 'Detect low battery from lock telemetry', 'done', '09:12'),
    step('p2', 'Link reservation ARB-30418, check arrival time', 'done', '09:12'),
    step('p3', 'Find eligible technician: Kowalski Service, ETA 45 min', 'done', '09:14'),
    step('p4', 'Dispatch technician (needs approval)', 'current', null, 'waiting on you'),
    step('p5', 'Confirm swap from lock telemetry ≥ 90%', 'todo'),
    step('p6', 'Tell the guest arrival instructions are unchanged', 'todo'),
  ],
  approvals: [card({
    id: 'apr-lock-1', caseId: LOCK, title: 'Dispatch Kowalski Service: replace lock batteries',
    policyReason: 'Policy: maintenance spend over €60 needs staff approval · expires 15:00',
    impact: 'A technician replaces the lock batteries before the 16:00 check-in.', cost: '€85', eta: '45 min', riskIfSkipped: 'Lockout',
    evidenceIds: ['E1', 'E2', 'E4'], expiresAt: rel(330),
    rationale: "Kowalski swapped this lock's batteries in March and replied within 20 min on 9 of their last 10 jobs [E4].",
    alternatives: ['Send the guest a backup code (no cost, more friction for the guest)', 'Ask the cleaner on site at 13:00 to swap them (€0, no spare batteries confirmed)'],
    editableFields: [
      { key: 'vendor', label: 'Vendor', kind: 'select', value: 'Kowalski Service (€85, 45 min)', options: ['Kowalski Service (€85, 45 min)', 'HausFix Berlin (€70, 2 h)'] },
      { key: 'arriveBy', label: 'Arrive by', kind: 'datetime', value: at('14:30') },
      { key: 'maxCost', label: 'Max cost (€)', kind: 'money', value: '85' },
      { key: 'noteToVendor', label: 'Note to vendor', kind: 'text', value: '' },
    ],
  })],
  timeline: [
    ev('t1', '18:40', 'message', 'guest', 'Guest wrote on WhatsApp', 'Lucia M.', null,
      turn('c1', '18:40', 'guest', 'whatsapp', 'We arrive around 16:00 with our 8-month-old after a long trip from Milan. Is there a cot?',
        ['it', 'Arriviamo verso le 16:00 con il nostro bimbo di 8 mesi dopo un lungo viaggio da Milano. Avete un lettino?'], '2026-11-26'), '2026-11-26'),
    ev('t2', '09:11', 'signal', 'warn', 'Lock telemetry: battery 6%', 'System', 'event iot.battery_low · device KB12-front'),
    ev('t3', '09:12', 'state', 'ai', 'Case created, linked to reservation ARB-30418', 'Station'),
    ev('t4', '09:12', 'state', 'neutral', 'State new → investigating', 'Station'),
    ev('t5', '09:14', 'tool', 'ai', 'Searched 3 years of history: 2 similar incidents', 'Station'),
    ev('t6', '09:14', 'tool', 'ai', 'Checked vendor availability: Kowalski on call', 'Station', 'tool vendors.search · 0.8s · simulated'),
    ev('t7', '09:15', 'state', 'danger', 'State investigating → needs_human · reason: policy (spend over €60)', 'Station'),
    ev('t8', '09:20', 'message', 'guest', 'Guest called', 'Lucia M.', null,
      turn('c2', '09:20', 'guest', 'voice', 'Hi, just checking the door will work, we land at 14:30.')),
    ev('t9', '09:21', 'message', 'ai', 'Replied on call', 'Station voice', null,
      turn('c3', '09:21', 'station', 'voice', "A technician is checking your door before you arrive. I'll message you once it's confirmed.")),
  ],
  evidence: [
    src('E1', 'src-lock-telemetry', 'telemetry', 'Lock KB12-front: battery 6%', 'Reported 09:11 today, dropping ~2%/day.', 'Same device as this case', 0.97, at('09:11')),
    src('E2', 'src-case-0877', 'past_case', '#C-0877 Lockout at 4% battery', 'Guest locked out 40 min; backup keypad also dead.', 'Same lock model, same building, 3 weeks ago', 0.91, '2026-11-07T22:40:00+01:00'),
    src('E3', 'src-guest-msg-lock', 'conversation', 'Guest message, 2 days ago', '"Arriving 16:00 with our 8-month-old, long trip from Milan"', 'Current reservation', 0.84, at('18:40', '2026-11-26')),
    src('E4', 'src-vendor-kowalski', 'vendor', 'Kowalski Service: history', 'Accepted 9 of 10 jobs in under 20 min; did the March swap here.', 'Eligible for lock work, on call today', 0.8, '2026-11-20T10:00:00+01:00'),
    src('E5', 'src-policy-maint', 'policy', 'Maintenance spend limits v3', 'Auto-approve up to €60; above that needs staff.', 'Sets the approval rule', 0.78, '2026-09-01T00:00:00+02:00'),
    src('E6', 'src-kb-access', 'knowledge', 'Backup-code guidance', 'Fix the device first when arrival is more than 4 h away.', 'The alternative being weighed', 0.66, '2026-10-12T00:00:00+02:00'),
  ],
  copilot: [
    msg('m1', 'system', '09:15', 'Station investigated before you opened this case'),
    msg('m2', 'staff', '09:27', 'Why not just send the backup code?'),
    msg('m3', 'station', '09:27', "The guest has an infant and arrives after a 9-hour trip [E3]. The last time a backup code was used at this lock, the keypad was dead too, so it didn't help [E2]. Policy prefers fixing the device when arrival is more than 4 h away [E6].",
      ['Read guest messages', 'Checked backup-code policy']),
  ],
});

// ---------------------------------------------------------------- case 2: heating (S01)

const HEAT = 'cas-heating';
const heating = ws(row(HEAT), {
  brief: 'The gas boiler in Mitte 4B shows fault F.28: no heating or hot water, 15 °C inside [E1]. A reset helped for a while and the fault came back [E5]. The family has a two-year-old with a runny nose and asks for a hotel tonight [E2]. Haustechnik Kowalczyk can come at 16:00 with a €180 weekend call-out [E3]; the owner is out of office until Monday [E6]. Station recommends booking a hotel now and dispatching the technician. Both go beyond the auto-approve limits [E4].',
  briefAt: rel(-5),
  context: { unit: 'Mitte 4B', guestName: 'Anna Z.', reservationRef: 'ARB-30377', stay: 'Until Tue 1 Dec' },
  plan: [
    step('p1', 'Detect repeated boiler fault F.28', 'done', '09:04'),
    step('p2', 'Guide guest through the standard reset', 'done', '09:06'),
    step('p3', 'Find an available heating technician', 'done', '09:20'),
    step('p4', 'Book hotel for tonight (needs approval)', 'current', null, 'waiting on you'),
    step('p5', 'Dispatch technician today 16:00 (needs approval)', 'todo'),
    step('p6', 'Contact the owner about a repair or a new boiler', 'todo'),
  ],
  approvals: [
    card({
      id: 'apr-heat-1', caseId: HEAT, title: 'Book a hotel for the family tonight', policyReason: 'Policy: guest accommodation over €80 needs staff approval',
      impact: 'Two adults and a child move to a nearby hotel for one night.', cost: '€120', eta: 'Today 15:00', riskIfSkipped: 'Child in a 15 °C flat overnight',
      evidenceIds: ['E1', 'E2', 'E4'], expiresAt: rel(240),
      rationale: 'The repair cannot be finished today, and the guest has a young child with symptoms [E2]. Policy allows relocation when heating is down more than 12 h [E4].',
      alternatives: ['Portable heaters (no cost; the technician says they are not sufficient)', 'Wait for the technician and decide at 17:00'],
      editableFields: [
        { key: 'maxCost', label: 'Max cost (€)', kind: 'money', value: '120' },
        { key: 'checkIn', label: 'Check-in', kind: 'datetime', value: at('15:00') },
      ],
    }),
    card({
      id: 'apr-heat-2', caseId: HEAT, title: 'Dispatch Haustechnik Kowalczyk today at 16:00', policyReason: 'Policy: weekend surcharge needs staff approval',
      impact: 'The technician inspects the boiler today and orders the part.', cost: '€180 + hours', eta: '16:00', riskIfSkipped: 'No heating until Monday 08:00',
      evidenceIds: ['E3', 'E5'], rationale: 'Monday at the normal rate is the alternative, but the family would be without heat for two more nights [E3].',
      alternatives: ['Monday 08:00 at the normal rate'],
      editableFields: [{ key: 'slot', label: 'Slot', kind: 'select', value: 'Today 16:00 (weekend surcharge)', options: ['Today 16:00 (weekend surcharge)', 'Monday 08:00 (normal rate)'] }],
    }),
  ],
  timeline: [
    ev('t1', '10:20', 'message', 'guest', 'Guest wrote', 'Anna Z.', null, turn('c1', '10:20', 'guest', 'chat', 'Any news? It is getting colder. The heater only warms the living room.', ['de', 'Gibt es etwas Neues? Es wird immer kälter. Der Heizkörper wärmt nur das Wohnzimmer.'], '2026-11-27'), '2026-11-27'),
    ev('t2', '09:04', 'signal', 'warn', 'Boiler fault F.28 reported by guest', 'Guest Communication'),
    ev('t3', '09:04', 'state', 'ai', 'Case created, linked to reservation ARB-30377', 'Station'),
    ev('t4', '09:06', 'tool', 'ai', 'Sent reset instructions', 'Station', 'tool guest.message · simulated'),
    ev('t5', '09:12', 'message', 'guest', 'Guest called back: fault is back', 'Anna Z.', null, turn('c2', '09:12', 'guest', 'voice', 'The reset worked for an hour, now the heating is off again and it is 15 degrees.')),
    ev('t6', '09:13', 'message', 'ai', 'Replied on call', 'Station voice', null, turn('c3', '09:13', 'station', 'voice', "I'm sorry about that. I'm arranging a technician and I'll update you within the hour.")),
    ev('t7', '09:18', 'tool', 'ai', 'Called Haustechnik Kowalczyk', 'Station', 'tool vendors.call · 1m 40s · simulated'),
    ev('t8', '09:19', 'tool', 'ai', 'Emailed owner: automatic out-of-office until Monday', 'Station', 'tool owner.email · simulated'),
    ev('t9', '09:22', 'state', 'danger', 'State investigating → needs_human · reason: policy (spend over limit)', 'Station'),
    ev('t10', '09:25', 'message', 'guest', 'Guest asked for a hotel', 'Anna Z.', null, turn('c4', '09:25', 'guest', 'chat', 'Our son has a runny nose now. Can you book us a hotel for tonight? We would pay later if you do not.', ['de', 'Unser Sohn hat jetzt Schnupfen. Können Sie uns ein Hotel für heute Nacht buchen? Wir würden später zahlen, falls nicht.'])),
  ],
  evidence: [
    src('E1', 'src-boiler-telemetry', 'telemetry', 'Boiler Mitte 4B: fault F.28', 'Ignition fault since 03:10, room temperature 15 °C.', 'Same device as this case', 0.95, at('09:04')),
    src('E2', 'src-guest-msgs-heat', 'conversation', 'Guest messages today', 'Child with a runny nose; guest asks for a hotel.', 'Current reservation', 0.88, at('09:25')),
    src('E3', 'src-vendor-kowalczyk', 'vendor', 'Haustechnik Kowalczyk: availability', 'Today 16:00 with €180 call-out, or Monday 08:00 at the normal rate.', 'Only heating technician reachable today', 0.84, at('09:18')),
    src('E4', 'src-policy-relocation', 'policy', 'Guest relocation policy v2', 'Relocation allowed when heating is down more than 12 h; over €80 needs staff.', 'Sets the approval rule', 0.8, '2026-09-01T00:00:00+02:00'),
    src('E5', 'src-kb-f28', 'knowledge', 'Boiler fault F.28 guidance', 'Reset once; if it returns, the ignition electrode usually needs replacing.', 'Explains the repeat fault', 0.72, '2026-08-14T00:00:00+02:00'),
    src('E6', 'src-owner-contact', 'contact', 'Owner: automatic reply', 'Out of office until Monday 30 November.', 'Owner cannot approve a repair today', 0.6, at('09:19')),
    src('E7', 'src-repair-0912', 'repair', 'Repair history: boiler, 2025', 'Thermostat replaced in 2025; no ignition work recorded.', 'Same unit, prior boiler work', 0.55, '2025-02-11T00:00:00+01:00'),
  ],
  copilot: [
    msg('m1', 'system', '09:22', 'Station investigated before you opened this case'),
    msg('m2', 'staff', '09:28', 'Is the hotel really needed if the technician comes at 16:00?'),
    msg('m3', 'station', '09:28', 'The technician may need a part, and the family has a child with symptoms [E2]. A fix tonight is not guaranteed [E3], and policy allows relocation when heating has been down for more than 12 h [E4].', ['Read guest messages', 'Checked relocation policy']),
  ],
});

// ---------------------------------------------------------------- case 3: cleaning conflict

const CLEAN = 'cas-cleaning-conflict';
const cleaning = ws(row(CLEAN), {
  brief: 'The cleaning for Kanalblick 3.1 is booked 13:30 to 16:00, but the guest was promised check-in at 15:00 after an early-arrival request [E2]. The schedule shows the clean cannot finish before 15:45 [E1]. A second cleaner from CleanBerlin can join at 14:00 for €45 [E3]. The evidence conflicts on whether early check-in was confirmed in writing [E4], so Station asks you to choose.',
  briefAt: rel(-8),
  context: { unit: 'Kanalblick 3.1', guestName: 'Tomas B.', reservationRef: 'ARB-30402', stay: 'Check-in today 15:00' },
  plan: [
    step('p1', 'Detect overlap between cleaning and check-in', 'done', '09:10'),
    step('p2', 'Read guest early-arrival request', 'done', '09:11'),
    step('p3', 'Check cleaner capacity today', 'done', '09:14'),
    step('p4', 'Choose: rush clean or delay check-in (needs approval)', 'current', null, 'waiting on you'),
    step('p5', 'Update cleaner schedule', 'todo'),
    step('p6', 'Confirm the final time with the guest', 'todo'),
  ],
  approvals: [
    card({
      id: 'apr-clean-1', caseId: CLEAN, title: 'Send a second cleaner to finish by 15:00', policyReason: 'Policy: extra cleaning spend needs staff approval',
      impact: 'Check-in stays at 15:00 as promised.', cost: '€45', eta: '14:00', riskIfSkipped: 'Guest waits in the lobby with luggage',
      evidenceIds: ['E1', 'E3'], rationale: 'A second cleaner halves the remaining time [E3] and keeps the promised time [E2].',
      alternatives: ['Delay check-in to 16:00 and add a welcome gesture'],
      editableFields: [{ key: 'maxCost', label: 'Max cost (€)', kind: 'money', value: '45' }],
    }),
    card({
      id: 'apr-clean-2', caseId: CLEAN, title: 'Move check-in to 16:00 and message the guest', policyReason: 'Policy: changing a promised time needs staff approval',
      impact: 'No extra cost; the guest gets a message with a coffee voucher.', cost: '€5', eta: 'Now', riskIfSkipped: 'Cleaning runs over the promised time',
      evidenceIds: ['E2', 'E4'], rationale: 'The early-arrival promise was not confirmed in writing [E4], so a short delay is defensible [E2].',
      alternatives: ['Send a second cleaner for €45'],
      editableFields: [{ key: 'newTime', label: 'New check-in', kind: 'datetime', value: at('16:00') }],
    }),
  ],
  timeline: [
    ev('t1', '16:20', 'message', 'guest', 'Guest asked for early check-in', 'Tomas B.', null, turn('c1', '16:20', 'guest', 'chat', 'We land at 13:00. Could we get into the apartment around 15:00?', ['de', 'Wir landen um 13:00. Könnten wir gegen 15:00 in die Wohnung?'], '2026-11-27'), '2026-11-27'),
    ev('t2', '16:25', 'message', 'ai', 'Replied: will try, not guaranteed', 'Station', null, turn('c2', '16:25', 'station', 'chat', 'We will try to have it ready at 15:00 and confirm today.', null, '2026-11-27'), '2026-11-27'),
    ev('t3', '09:10', 'signal', 'warn', 'Schedule overlap detected', 'System', 'cleaning 13:30–16:00 vs check-in 15:00'),
    ev('t4', '09:10', 'state', 'ai', 'Case created, linked to reservation ARB-30402', 'Station'),
    ev('t5', '09:11', 'tool', 'ai', 'Read guest conversation', 'Station'),
    ev('t6', '09:14', 'tool', 'ai', 'Checked cleaner capacity: CleanBerlin has a second cleaner free', 'Station', 'tool cleaners.search · 0.6s · simulated'),
    ev('t7', '09:16', 'state', 'danger', 'State investigating → needs_human · reason: conflicting_evidence', 'Station'),
    ev('t8', '09:20', 'message', 'guest', 'Guest messaged from the airport', 'Tomas B.', null, turn('c3', '09:20', 'guest', 'voice', 'Hi, we are at the airport, is 15:00 still fine?')),
    ev('t9', '09:21', 'message', 'ai', 'Replied on call', 'Station voice', null, turn('c4', '09:21', 'station', 'voice', "I'm checking this right now and will confirm the exact time within the hour.")),
  ],
  evidence: [
    src('E1', 'src-clean-schedule', 'knowledge', 'Cleaning schedule, Saturday', 'Kanalblick 3.1: 13:30–16:00, one cleaner.', 'Defines the overlap', 0.93, at('08:00')),
    src('E2', 'src-guest-msgs-clean', 'conversation', 'Guest early-arrival request', 'Asked for 15:00; Station replied "will try".', 'Source of the promise', 0.88, at('16:25', '2026-11-27')),
    src('E3', 'src-vendor-cleanberlin', 'vendor', 'CleanBerlin: second cleaner', 'Available 14:00 for €45 flat.', 'Option to keep the promise', 0.8, at('09:14')),
    src('E4', 'src-policy-early', 'policy', 'Early check-in policy v1', 'Early check-in is best-effort unless confirmed in writing.', 'Conflicts with the reply sent to the guest', 0.74, '2026-06-01T00:00:00+02:00'),
    src('E5', 'src-case-0702', 'past_case', '#C-0702 Cleaning overrun', 'Check-in delayed 45 min; guest accepted a coffee voucher.', 'Similar case last month', 0.62, '2026-10-19T00:00:00+02:00'),
  ],
  copilot: [
    msg('m1', 'system', '09:16', 'Station investigated before you opened this case'),
    msg('m2', 'station', '09:16', 'The evidence conflicts: the guest was told "will try" [E2], while policy treats early check-in as best-effort [E4]. Both options are reasonable, so I need you to choose.', ['Read guest conversation', 'Checked early check-in policy']),
  ],
});

export const WORKSPACES: Record<string, CaseWorkspace> = { [LOCK]: lock, [HEAT]: heating, [CLEAN]: cleaning };

/** Minimal workspace for rows without a hand-written one. */
export function minimalWorkspace(r: OperationsRow, now = FIXTURE_NOW): CaseWorkspace {
  return {
    row: r, brief: r.nextAction, briefAt: r.updatedAt,
    plan: [{ id: 'p1', label: r.nextAction, status: r.aiState === 'done' ? 'done' : 'current', at: null, note: null }],
    approvals: [],
    timeline: [
      { id: 't1', at: new Date(now.getTime() - 3_600_000).toISOString(), kind: 'state', tone: 'ai', label: 'Case created', actor: 'Station', detail: null, turn: null },
      { id: 't2', at: r.updatedAt, kind: 'state', tone: 'neutral', label: `State → ${r.aiState.replaceAll('_', ' ')}`, actor: 'Station', detail: null, turn: null },
    ],
    evidence: [],
    context: { unit: r.property, guestName: r.guestInitials ?? 'Unknown guest', reservationRef: `ARB-${r.ref.replace(/\D/g, '')}`, stay: '—' },
    allowedCommands: commandsFor(r),
    copilot: [],
  };
}

// ---------------------------------------------------------------- sources for every evidence id

const S = (sourceId: string, title: string, origin: string, recordedAt: string, body: string): SourceRecord => ({ sourceId, title, origin, recordedAt, visibility: 'staff', body });
export const SOURCES: Record<string, SourceRecord> = Object.fromEntries([
  S('src-lock-telemetry', 'Lock KB12-front: battery 6%', 'Lock telemetry · device KB12-front', at('09:11'), 'Battery: 6% · Model: smart lock v3 · Last swap: 2026-03-04'),
  S('src-case-0877', '#C-0877 Lockout at 4% battery', 'Case #C-0877 · resolved', '2026-11-07T22:40:00+01:00', 'Guest could not get in at 22:40. Keypad unresponsive. Technician arrived 23:20. Root cause: battery at 4%, keypad shares the same power.'),
  S('src-guest-msg-lock', 'Guest message, 2 days ago', 'WhatsApp · ARB-30418', at('18:40', '2026-11-26'), 'Guest wrote (Italian, translated): "We arrive around 16:00 with our 8-month-old after a long trip from Milan. Is there a cot?"'),
  S('src-vendor-kowalski', 'Kowalski Service: history', 'Contacts · vendor V-014', '2026-11-20T10:00:00+01:00', 'Capabilities: locks, electrical. Hours: 07–22. Call-out: €85. Reliability: 90% acceptance, median ETA 38 min.'),
  S('src-policy-maint', 'Maintenance spend limits v3', 'Policy · maint-spend v3', '2026-09-01T00:00:00+02:00', 'Station may auto-dispatch maintenance up to €60 per case. Above €60 needs support-staff approval. Above €300 needs a lead.'),
  S('src-kb-access', 'Backup-code guidance', 'Knowledge · access-01', '2026-10-12T00:00:00+02:00', 'Backup codes are a fallback. When more than 4 h remain before arrival, fix the device first. Codes are never shown in the Station UI.'),
  S('src-boiler-telemetry', 'Boiler Mitte 4B: fault F.28', 'Boiler telemetry · device HB-4B', at('09:04'), 'Fault F.28 (ignition) since 03:10. Room temperature 15 °C. Hot water unavailable. One reset at 09:06, fault returned 09:12.'),
  S('src-guest-msgs-heat', 'Guest messages today', 'Chat and voice · ARB-30377', at('09:25'), 'Guest reports the heater only warms the living room, then that the child has a runny nose, and asks for a hotel tonight. Willing to pay later if the hotel is not arranged.'),
  S('src-vendor-kowalczyk', 'Haustechnik Kowalczyk: availability', 'Phone call · vendor V-022', at('09:18'), 'Can come today at 16:00 with weekend surcharge (€180 call-out plus hours), or Monday at 08:00 at the normal rate.'),
  S('src-policy-relocation', 'Guest relocation policy v2', 'Policy · relocation v2', '2026-09-01T00:00:00+02:00', 'When heating or hot water is down more than 12 h, Station may relocate guests. Accommodation up to €80 per night is auto-approved; above that needs staff.'),
  S('src-kb-f28', 'Boiler fault F.28 guidance', 'Knowledge · heating-04', '2026-08-14T00:00:00+02:00', 'F.28 is an ignition fault. Guests may reset once. If it returns within a day, the ignition electrode usually needs replacing and a technician is required.'),
  S('src-owner-contact', 'Owner: automatic reply', 'Email · owner contact', at('09:19'), 'Automatic reply: out of office until Monday 30 November. For emergencies contact the property manager.'),
  S('src-repair-0912', 'Repair history: boiler, 2025', 'Repairs · Mitte 4B', '2025-02-11T00:00:00+01:00', 'Thermostat replaced in February 2025. No ignition work recorded since installation.'),
  S('src-clean-schedule', 'Cleaning schedule, Saturday', 'Housekeeping schedule', at('08:00'), 'Kanalblick 3.1: 13:30 to 16:00, one cleaner (CleanBerlin team 2). Previous guest checks out 11:00.'),
  S('src-guest-msgs-clean', 'Guest early-arrival request', 'Chat · ARB-30402', at('16:25', '2026-11-27'), 'Guest (German, translated): "We land at 13:00. Could we get into the apartment around 15:00?" Station replied: "We will try to have it ready at 15:00 and confirm today."'),
  S('src-vendor-cleanberlin', 'CleanBerlin: second cleaner', 'Phone call · vendor V-031', at('09:14'), 'A second cleaner is available from 14:00 for a €45 flat fee. Needs 30 minutes notice.'),
  S('src-policy-early', 'Early check-in policy v1', 'Policy · checkin v1', '2026-06-01T00:00:00+02:00', 'Early check-in is best-effort unless confirmed in writing by staff. If a promised time cannot be kept, offer a small goodwill gesture.'),
  S('src-case-0702', '#C-0702 Cleaning overrun', 'Case #C-0702 · resolved', '2026-10-19T00:00:00+02:00', 'Cleaning overran by 45 minutes. Check-in delayed. Guest accepted a coffee voucher and left a neutral review.'),
].map(s => [s.sourceId, s]));

// ---------------------------------------------------------------- canned copilot replies

export interface CannedReply { steps: string[]; text: string; draft?: string }
export const CANNED_REPLIES: Record<string, Partial<Record<CopilotCommand, CannedReply>>> = {
  [LOCK]: {
    investigate: { steps: ['Searched history', 'Re-read telemetry'], text: 'Nothing new beyond [E1] and [E2]. Battery is still at 6% and the recommendation stands.' },
    compare_options: { steps: ['Searched history', 'Checked vendor and policy'], text: 'Dispatch Kowalski: €85, fixed by about 14:30, high confidence [E4].\nHausFix: €70, 2 h ETA, close to arrival.\nCleaner swap at 13:00: €0, but no spare batteries confirmed.\nRecommend Kowalski.' },
    draft_guest_reply: { steps: ['Read guest messages', 'Checked tone guidance'], text: 'Draft, not sent:', draft: 'Ciao Lucia, a technician is checking your front-door lock this afternoon so everything is ready at 16:00. A cot is set up in the bedroom. Safe travels!' },
    retry_vendor: { steps: ['Checked vendor status', 'Re-sent the request'], text: 'Kowalski has not been contacted yet because the dispatch is waiting for your approval [E4].' },
    schedule_followup: { steps: ['Checked calendar', 'Scheduled a check'], text: 'Follow-up scheduled for 14:45: Station will confirm the battery level from telemetry [E1].' },
    escalate: { steps: ['Checked on-call lead'], text: 'The lead is on call. Escalating raises priority to P1 and notifies them. Use the Escalate button above to confirm.' },
  },
  [HEAT]: {
    investigate: { steps: ['Searched history', 'Re-read telemetry'], text: 'The boiler is still in fault F.28 and the flat is at 15 °C [E1]. Nothing has changed since the guest call.' },
    compare_options: { steps: ['Checked vendor and policy'], text: 'Hotel tonight: €120, certain warmth for the child [E2][E4].\nTechnician at 16:00: €180 plus hours, may still need a part [E3].\nRecommend both.' },
    draft_guest_reply: { steps: ['Read guest messages'], text: 'Draft, not sent:', draft: 'Hello Anna, I am sorry about the cold. A technician can come today at 16:00, and we are arranging a hotel for tonight so your son stays warm. I will confirm both within the hour.' },
    retry_vendor: { steps: ['Checked vendor status'], text: 'Haustechnik Kowalczyk has offered 16:00 today; they are waiting for your approval [E3].' },
    schedule_followup: { steps: ['Scheduled a check'], text: 'Follow-up scheduled for 16:30 to confirm the technician arrived.' },
    escalate: { steps: ['Checked on-call lead'], text: 'Escalating raises priority to P1. Use the Escalate button above to confirm.' },
  },
  [CLEAN]: {
    investigate: { steps: ['Searched history', 'Checked schedule'], text: 'The clean cannot finish before 15:45 with one cleaner [E1]. A similar overrun last month ended with a coffee voucher [E5].' },
    compare_options: { steps: ['Checked cleaners and policy'], text: 'Second cleaner: €45, keeps 15:00 [E3].\nMove to 16:00: €5 voucher, within policy [E4][E5].\nBoth are reasonable; the €45 option protects the promise.' },
    draft_guest_reply: { steps: ['Read guest messages'], text: 'Draft, not sent:', draft: 'Hello Tomas, your apartment will be ready at 16:00 at the latest, and we would like to offer you a coffee on us. I will confirm as soon as the cleaning is finished.' },
    retry_vendor: { steps: ['Checked vendor status'], text: 'CleanBerlin has a second cleaner free from 14:00; they need 30 minutes notice [E3].' },
    schedule_followup: { steps: ['Scheduled a check'], text: 'Follow-up scheduled for 14:30 to confirm the cleaning progress.' },
    escalate: { steps: ['Checked on-call lead'], text: 'Escalating raises priority to P1. Use the Escalate button above to confirm.' },
  },
};
