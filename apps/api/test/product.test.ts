import type {
  Conversation,
  GuestLink,
  GuestStay,
  GuestTicketDetail,
  GuestTickets,
  JoinGrant,
  Paged,
  ReservationSummary,
  StaffDirectory,
  TicketDetail,
  TicketList,
} from '@arbio-station/api-client/contracts';
import { jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaffAccount } from '../src/auth/enrollment.js';
import { totp } from '../src/auth/totp.js';
import { createTestDatabase } from '../src/db/client.js';
import { mergeCookies } from './helpers/app.js';
import {
  call,
  createStationApp,
  knownSecrets,
  type StationTestApp,
  signedPost,
  staffSession,
} from './helpers/station.js';

const ANNA = 'rsv-3eeb36b503f1';
const SARAH = 'rsv-03585cf0370c';
const LENA = { staffId: 'lena.hartmann', team: 'guest_comm_de_at', role: 'member' } as const;
const JONAS = { staffId: 'jonas.albrecht', team: 'property_management_de', role: 'lead' } as const;

/** A tiny valid JPEG (magic bytes + filler). */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 0xff, 0xd9]);

const upload = (t: StationTestApp, path: string, auth: { bearer?: string; cookie?: string }) =>
  Promise.resolve(
    t.app.request(path, {
      method: 'POST',
      headers: {
        origin: 'http://localhost:5173',
        'content-type': 'image/jpeg',
        'x-file-name': encodeURIComponent('boiler photo.jpg'),
        ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
        ...(auth.cookie ? { cookie: auth.cookie } : {}),
      },
      body: JPEG,
    }),
  );

const json = async <T>(res: Response, status = 200): Promise<T> => {
  if (res.status !== status) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
};

const link = async (t: StationTestApp, cookie: string, reservationId: string) =>
  json<GuestLink>(await call(t, 'POST', '/guest-links', { cookie, body: { reservationId } }), 201);

describe('v1 product API: a fresh station, staff and guests end to end', () => {
  let t: StationTestApp;
  let lena: string;
  let jonas: string;
  let anna: GuestLink;
  let sarah: GuestLink;
  let reportId: string;

  beforeAll(async () => {
    t = await createStationApp({ env: { VOICE_GRANT_SECRET: 'g'.repeat(40) } });
    lena = await staffSession(t, LENA);
    jonas = await staffSession(t, JONAS);
  });
  afterAll(async () => t.close());

  it('boots with zero tickets', async () => {
    const list = await json<TicketList>(await call(t, 'GET', '/tickets', { cookie: lena }));
    expect(list.data).toEqual([]);
    expect(list.meta.total).toBe(0);
    expect(Object.values(list.meta.viewCounts).every((n) => n === 0)).toBe(true);
    expect((await call(t, 'GET', '/tickets')).status).toBe(401);
  });

  it('guest links carry the full URL with the token in the fragment', async () => {
    anna = await link(t, lena, ANNA);
    expect(anna.url).toBe(`https://station.arbio.example/s/${ANNA}#t=${anna.token}`);
    sarah = await link(t, lena, SARAH);
    const { links } = await json<{ links: { linkId: string; revokedAt: string | null }[] }>(
      await call(t, 'GET', `/guest-links?reservationId=${ANNA}`, { cookie: lena }),
    );
    expect(links).toHaveLength(1);
    expect(links[0]?.revokedAt).toBeNull();
  });

  it('GET /guest/stay is guest-scoped and leaks nothing (allowlist, no-leak)', async () => {
    const stay = await json<GuestStay>(await call(t, 'GET', '/guest/stay', { bearer: anna.token }));
    expect(stay.reservationId).toBe(ANNA);
    expect(stay.guest.firstName.length).toBeGreaterThan(0);
    const text = JSON.stringify(stay);
    const r = t.pack.reservation(ANNA);
    const unit = r ? t.pack.resolveUnit(r.unitResourceId) : undefined;
    if (!r || !unit) throw new Error('fixture');
    // No operational notes, owner/building contacts, other reservations, guest contacts.
    for (const note of unit.operationalNotes) {
      if (note.text.length > 20) expect(text).not.toContain(note.text.slice(0, 40));
    }
    for (const p of [unit.propertyOwner, unit.buildingManagement, ...unit.pointOfContacts]) {
      if (p?.email) expect(text).not.toContain(p.email);
      if (p?.phone) expect(text).not.toContain(p.phone);
    }
    const g = r.guest as { email?: string; phone?: string; lastName: string };
    if (g.email) expect(text).not.toContain(g.email);
    if (g.phone) expect(text).not.toContain(g.phone);
    for (const other of t.pack.reservationsForUnit(r.unitResourceId)) {
      if (other.resourceId !== ANNA) expect(text).not.toContain(other.resourceId);
    }
    // No code except the Wi-Fi password the guest may see during the stay.
    const wifi = stay.unit.wifi?.password;
    for (const secret of knownSecrets(t.pack)) {
      if (secret === wifi) continue;
      expect(text).not.toMatch(
        new RegExp(
          `(?<![0-9A-Za-z])${secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z])`,
        ),
      );
    }
    // Access codes come only through /guest/access; the guide too is scrubbed.
    expect((await call(t, 'GET', '/guest/access', { bearer: anna.token })).status).toBe(200);
    const guide = await json<{ entries: unknown[] }>(
      await call(t, 'GET', '/guest/guide', { bearer: anna.token }),
    );
    for (const secret of knownSecrets(t.pack)) {
      if (secret.length >= 5) expect(JSON.stringify(guide)).not.toContain(secret);
    }
  });

  it('the guest reports a problem with a photo: the ticket appears for staff, live', async () => {
    const photo = await json<{ attachmentId: string; ticketId: string | null }>(
      await upload(t, '/guest/attachments', { bearer: anna.token }),
      201,
    );
    expect(photo.ticketId).toBeNull();
    // Another guest cannot use that upload.
    const stolen = await call(t, 'POST', '/guest/reports', {
      bearer: sarah.token,
      body: {
        intentId: 'report-sarah-1',
        category: 'equipment',
        description: 'x',
        attachmentIds: [photo.attachmentId],
      },
    });
    expect(stolen.status).toBe(400);
    const before = t.notices.length;
    const res = await call(t, 'POST', '/guest/reports', {
      bearer: anna.token,
      body: {
        intentId: 'report-anna-1',
        category: 'equipment',
        description: 'The dishwasher shows an error and does not start',
        attachmentIds: [photo.attachmentId],
      },
    });
    const report = await json<{ ticketId: string; duplicate: boolean }>(res, 202);
    reportId = report.ticketId;
    expect(
      t.notices.slice(before).some((n) => n.resource === 'ticket' && n.ticketId === reportId),
    ).toBe(true);
    // Idempotent per intentId.
    const again = await call(t, 'POST', '/guest/reports', {
      bearer: anna.token,
      body: { intentId: 'report-anna-1', category: 'equipment', description: 'again' },
    });
    expect(await json(again, 200)).toEqual({ ticketId: reportId, duplicate: true });

    const list = await json<TicketList>(
      await call(t, 'GET', '/tickets?q=dishwasher', { cookie: lena }),
    );
    expect(list.data.map((r) => r.ticketId)).toEqual([reportId]);
    expect(list.data[0]?.channel).toBe('guest_app');
    const detail = await json<TicketDetail>(
      await call(t, 'GET', `/tickets/${reportId}/detail`, { cookie: lena }),
    );
    expect(detail.attachments.map((a) => a.attachmentId)).toEqual([photo.attachmentId]);
    expect(detail.timeline.map((e) => e.kind)).toContain('attachment');
    expect(detail.guests[0]?.reservationId).toBe(ANNA);
    expect(detail.allowedCommands).toContain('claim');

    // The photo: staff yes, the guest yes, another guest no.
    const url = `/attachments/${photo.attachmentId}`;
    const staffRead = await call(t, 'GET', url, { cookie: lena });
    expect(staffRead.status).toBe(200);
    expect(staffRead.headers.get('cache-control')).toBe('private, no-store');
    expect(staffRead.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await call(t, 'GET', url, { bearer: anna.token })).status).toBe(200);
    expect((await call(t, 'GET', url, { bearer: sarah.token })).status).toBe(404);
    expect((await call(t, 'GET', url)).status).toBe(401);
  });

  it('guest A never reads guest B', async () => {
    const mine = await json<GuestTickets>(
      await call(t, 'GET', '/guest/tickets', { bearer: anna.token }),
    );
    expect(mine.tickets.map((x) => x.ticketId)).toEqual([reportId]);
    const theirs = await json<GuestTickets>(
      await call(t, 'GET', '/guest/tickets', { bearer: sarah.token }),
    );
    expect(theirs.tickets).toEqual([]);
    expect(
      (await call(t, 'GET', `/guest/tickets/${reportId}`, { bearer: sarah.token })).status,
    ).toBe(404);
    const detail = await json<GuestTicketDetail>(
      await call(t, 'GET', `/guest/tickets/${reportId}`, { bearer: anna.token }),
    );
    expect(detail.ticketId).toBe(reportId);
    expect(detail.attachments).toHaveLength(1);
    // Templates only: the guest's own free text is not echoed back.
    expect(JSON.stringify(detail)).not.toContain('dishwasher shows an error');
  });

  it('claim, note, handover (staff alert), resolve (guest notice + email), close', async () => {
    const claim = await call(t, 'POST', `/tickets/${reportId}/claim`, { cookie: lena });
    expect(claim.status).toBe(200);
    const note = await call(t, 'POST', `/tickets/${reportId}/notes`, {
      cookie: lena,
      body: { text: 'Called the guest, the door code is 4711. Technician tomorrow.' },
    });
    expect(note.status).toBe(200);
    const handover = await call(t, 'POST', `/tickets/${reportId}/handover`, {
      cookie: lena,
      body: { toTeam: 'property_management_de', reason: 'Needs a technician' },
    });
    expect(handover.status).toBe(200);
    expect((await call(t, 'POST', `/tickets/${reportId}/accept`, { cookie: jonas })).status).toBe(
      200,
    );
    const progress = await call(t, 'POST', `/tickets/${reportId}/status`, {
      cookie: jonas,
      body: { to: 'in_progress', reason: 'Technician booked' },
    });
    expect(progress.status).toBe(200);
    // open → closed directly is not a valid transition.
    const early = await call(t, 'POST', `/tickets/${reportId}/status`, {
      cookie: jonas,
      body: { to: 'closed', reason: 'done' },
    });
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_TRANSITION',
    );

    const resolve = await call(t, 'POST', `/tickets/${reportId}/status`, {
      cookie: jonas,
      body: { to: 'resolved_pending_guest_notice', reason: 'Technician fixed it' },
    });
    expect(resolve.status).toBe(200);
    await t.holder.current().idle();

    const detail = await json<TicketDetail>(
      await call(t, 'GET', `/tickets/${reportId}/detail`, { cookie: lena }),
    );
    // The note is redacted; the guest was told in the app and the ticket closed itself.
    expect(JSON.stringify(detail.timeline)).not.toContain('4711');
    expect(detail.timeline.some((e) => e.eventType === 'GuestNotified')).toBe(true);
    expect(detail.row.status).toBe('closed');
    // Notifications: staff alert for the handover, guest e-mail for the status changes.
    const kinds = t.notifier.sent.map((m) => m.kind);
    expect(kinds).toContain('staff_handover');
    expect(kinds).toContain('guest_status_changed');
    for (const m of t.notifier.sent) expect(m.text).not.toContain('4711');
    const attempts = detail.timeline.filter((e) => e.eventType === 'NotificationAttempted');
    expect(attempts.length).toBeGreaterThan(0);
    expect(JSON.stringify(attempts)).not.toContain('@');

    // The guest sees every stage and the notices.
    const g = await json<GuestTicketDetail>(
      await call(t, 'GET', `/guest/tickets/${reportId}`, { bearer: anna.token }),
    );
    expect(g.status).toBe('closed');
    expect(g.history.map((h) => h.status)).toContain('resolved');
    const { notifications } = await json<{ notifications: { id: string; read: boolean }[] }>(
      await call(t, 'GET', '/guest/notifications', { bearer: anna.token }),
    );
    expect(notifications.length).toBeGreaterThan(0);
    const read = await call(t, 'POST', '/guest/notifications/read', {
      bearer: anna.token,
      body: { ids: [notifications[0]?.id] },
    });
    expect(read.status).toBe(200);
    const after = await json<{ notifications: { id: string; read: boolean }[] }>(
      await call(t, 'GET', '/guest/notifications', { bearer: anna.token }),
    );
    expect(after.notifications.find((n) => n.id === notifications[0]?.id)?.read).toBe(true);
  });

  it('a close with blockers answers 409 with the blockers', async () => {
    const created = await json<{ ticketId: string }>(
      await call(t, 'POST', '/tickets', {
        cookie: lena,
        body: {
          requestId: 'req-close-guard',
          title: 'Smoke detector beeps',
          description: 'Reported by the cleaner',
          category: 'safety',
          reservationId: ANNA,
        },
      }),
      201,
    );
    const id = created.ticketId;
    await t.holder.current().ticketCommand(id, (caseId) => ({
      type: 'OpenSubticket',
      caseId,
      actor: { source: 'system' },
      subticket: {
        kind: 'repair',
        owningTeam: 'property_management_de',
        description: 'Replace battery',
      },
    }));
    const resolved = await call(t, 'POST', `/tickets/${id}/status`, {
      cookie: lena,
      body: { to: 'resolved_pending_guest_notice', reason: 'checked' },
    });
    expect(resolved.status).toBe(200);
    const close = await call(t, 'POST', `/tickets/${id}/status`, {
      cookie: lena,
      body: { to: 'closed', reason: 'done' },
    });
    expect(close.status).toBe(409);
    const body = (await close.json()) as { error: { code: string; issues: { message: string }[] } };
    expect(body.error.code).toBe('INVALID_TRANSITION');
    expect(body.error.issues.map((i) => i.message)).toContain('open_subtickets');
    // Idempotent create, and the urgent safety ticket raised a staff alert.
    const repeat = await call(t, 'POST', '/tickets', {
      cookie: lena,
      body: {
        requestId: 'req-close-guard',
        title: 'Smoke detector beeps',
        description: 'Reported by the cleaner',
        category: 'safety',
        reservationId: ANNA,
      },
    });
    expect(await json(repeat, 200)).toEqual({ ticketId: id });
    await t.holder.current().idle();
    expect(t.notifier.sent.some((m) => m.kind === 'staff_urgent_ticket' && m.ticketId === id)).toBe(
      true,
    );
  });

  it('voice intake needs the guest’s yes; the transcript links itself to the ticket', async () => {
    const conversationId = 'conv-voice-0001';
    const guestCase = {
      schemaVersion: 1,
      extractionId: 'voice-ext-1',
      conversationId,
      reservationId: SARAH,
      reportedAt: t.clock.now().toISOString(),
      language: 'en',
      category: 'internet',
      title: 'Wi-Fi does not work',
      summary: 'The guest cannot connect to the Wi-Fi',
      suggestedPriority: 'medium',
      confidence: 0.9,
    };
    const refused = await signedPost(t, '/intake/guest-case', guestCase);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'GUEST_CONFIRMATION_REQUIRED',
    );
    t.clock.advanceMinutes(1);
    const opened = await json<{ ticketId: string }>(
      await signedPost(t, '/intake/guest-case', { ...guestCase, guestConfirmed: true }),
      202,
    );
    const upsert = {
      schemaVersion: 1,
      conversationId,
      voiceSessionId: 'vs-0001',
      channel: 'voice',
      status: 'active',
      reservationId: SARAH,
      unitId: null,
      language: 'en',
      startedAt: t.clock.now().toISOString(),
      endedAt: null,
      summary: 'Wi-Fi problem, ticket sent',
      turns: [
        {
          id: 't1',
          at: t.clock.now().toISOString(),
          speaker: 'guest',
          speakerName: null,
          text: 'The wifi is down, the code 4711 did not help',
          originalText: null,
          language: 'en',
        },
        {
          id: 't2',
          at: t.clock.now().toISOString(),
          speaker: 'station',
          speakerName: null,
          text: 'Shall I send this to the Arbio team?',
          originalText: null,
          language: 'en',
        },
      ],
      ticketIds: [],
      handledBy: { kind: 'ai' },
    };
    const first = await json<{ turnsStored: number }>(
      await signedPost(t, '/intake/conversations', upsert),
    );
    expect(first.turnsStored).toBe(2);
    t.clock.advanceMinutes(1);
    // Append-only and idempotent: t1 is not rewritten, t3 is added.
    const second = await json<{ turnsStored: number }>(
      await signedPost(t, '/intake/conversations', {
        ...upsert,
        turns: [
          { ...upsert.turns[0], text: 'rewritten' },
          {
            id: 't3',
            at: t.clock.now().toISOString(),
            speaker: 'guest',
            speakerName: null,
            text: 'Yes please',
            originalText: null,
            language: 'en',
          },
        ],
      }),
    );
    expect(second.turnsStored).toBe(3);

    const conv = await json<Conversation>(
      await call(t, 'GET', `/conversations/${conversationId}`, { cookie: lena }),
    );
    expect(conv.ticketIds).toEqual([opened.ticketId]);
    expect(conv.turns.map((x) => x.id)).toEqual(['t1', 't2', 't3']);
    expect(conv.turns[0]?.text).not.toContain('rewritten');
    expect(conv.turns[0]?.text).not.toContain('4711');
    expect(conv.recordingUrl).toBeNull();
    expect(
      (await call(t, 'GET', `/conversations/${conversationId}/recording`, { cookie: lena })).status,
    ).toBe(404);
    const live = await json<Paged<{ conversationId: string }>>(
      await call(t, 'GET', '/conversations?active=true', { cookie: lena }),
    );
    expect(live.data.map((c) => c.conversationId)).toEqual([conversationId]);
    const detail = await json<TicketDetail>(
      await call(t, 'GET', `/tickets/${opened.ticketId}/detail`, { cookie: lena }),
    );
    expect(detail.conversations.map((c) => c.conversationId)).toEqual([conversationId]);
    expect(detail.row.channel).toBe('voice');

    // Takeover: a ≤ 10 min grant for this session and person.
    const grant = await json<JoinGrant>(
      await call(t, 'POST', `/conversations/${conversationId}/join`, { cookie: lena }),
    );
    const { payload } = await jwtVerify(grant.grant, new TextEncoder().encode('g'.repeat(40)), {
      audience: 'voice-operator',
      currentDate: t.clock.now(),
    });
    expect(payload).toMatchObject({ sub: 'lena.hartmann', sid: 'vs-0001', cid: conversationId });
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(600);
    t.clock.advanceMinutes(1);
    await signedPost(t, '/intake/conversations', {
      ...upsert,
      status: 'ended',
      endedAt: t.clock.now().toISOString(),
      turns: [],
    });
    expect(
      (await call(t, 'POST', `/conversations/${conversationId}/join`, { cookie: lena })).status,
    ).toBe(409);
  });

  it('a revoked link is refused everywhere with 401 TOKEN_REVOKED', async () => {
    const { links } = await json<{ links: { linkId: string }[] }>(
      await call(t, 'GET', `/guest-links?reservationId=${SARAH}`, { cookie: lena }),
    );
    const id = links[0]?.linkId ?? '';
    const revoked = await json<{ revokedAt: string | null }>(
      await call(t, 'POST', `/guest-links/${id}/revoke`, { cookie: lena }),
    );
    expect(revoked.revokedAt).not.toBeNull();
    for (const path of ['/guest/status', '/guest/stay', '/guest/tickets']) {
      const res = await call(t, 'GET', path, { bearer: sarah.token });
      expect(res.status, path).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('TOKEN_REVOKED');
    }
    expect((await call(t, 'POST', `/guest-links/${id}/revoke`, { cookie: jonas })).status).toBe(
      200,
    );
  });

  it('directory, reservations search and /me', async () => {
    const dir = await json<StaffDirectory>(
      await call(t, 'GET', '/staff/directory', { cookie: lena }),
    );
    expect(dir.staff.map((s) => s.staffId)).toEqual(
      expect.arrayContaining(['lena.hartmann', 'jonas.albrecht']),
    );
    expect(dir.teams).toHaveLength(6);
    const found = await json<Paged<ReservationSummary>>(
      await call(t, 'GET', `/reservations?q=${ANNA}`, { cookie: lena }),
    );
    expect(found.data.map((r) => r.reservationId)).toEqual([ANNA]);
    expect(JSON.stringify(found)).not.toContain('@');
    const me = await json<{ actor: { name: string; email: string } }>(
      await call(t, 'GET', '/me', { cookie: lena }),
    );
    expect(me.actor.name).toBe('Lena Hartmann');
  });

  it('views and filters on GET /tickets', async () => {
    const all = await json<TicketList>(
      await call(t, 'GET', '/tickets?includeClosed=true', { cookie: lena }),
    );
    expect(all.meta.total).toBe(3);
    const open = await json<TicketList>(await call(t, 'GET', '/tickets', { cookie: lena }));
    expect(open.meta.total).toBe(2);
    const urgent = await json<TicketList>(
      await call(t, 'GET', '/tickets?view=urgent', { cookie: lena }),
    );
    expect(urgent.data.every((r) => r.priority === 'urgent')).toBe(true);
    const page = await json<TicketList>(await call(t, 'GET', '/tickets?limit=1', { cookie: lena }));
    expect(page.data).toHaveLength(1);
    expect(page.meta.nextCursor).not.toBeNull();
    const next = await json<TicketList>(
      await call(t, 'GET', `/tickets?limit=1&cursor=${page.meta.nextCursor}`, { cookie: lena }),
    );
    expect(next.data[0]?.ticketId).not.toBe(page.data[0]?.ticketId);
    expect((await call(t, 'GET', '/tickets?status=bogus', { cookie: lena })).status).toBe(400);
    const two = await json<TicketList>(
      await call(t, 'GET', '/tickets?priority=urgent&priority=medium', { cookie: lena }),
    );
    expect(two.meta.total).toBe(2);
  });
});

describe('staff enrolment (one-time link → password → TOTP → 2FA session)', () => {
  let t: StationTestApp;
  beforeAll(async () => {
    t = await createStationApp();
  });
  afterAll(async () => t.close());

  it('enrols once and yields a 2FA-verified session; the link then answers 404', async () => {
    const issued = await createStaffAccount(
      { db: t.deps.db, env: t.deps.env, logger: t.deps.logger, clock: t.clock },
      {
        email: 'Mira.Koch@arbio.example',
        name: 'Mira Koch',
        team: 'guest_comm_de_at',
        role: 'lead',
      },
    );
    expect(issued.url).toMatch(
      /^https:\/\/station\.arbio\.example\/ops\/enroll\/[A-Za-z0-9_-]{40,}$/,
    );
    const token = issued.url.split('/').at(-1) ?? '';
    expect(t.logs.join('\n')).not.toContain(token);
    const info = await json<{ email: string; name: string }>(
      await call(t, 'GET', `/enrollment/${token}`),
    );
    expect(info).toMatchObject({ email: 'mira.koch@arbio.example', name: 'Mira Koch' });
    expect(
      (await call(t, 'POST', `/enrollment/${token}/password`, { body: { password: 'short' } }))
        .status,
    ).toBe(400);
    const pw = await call(t, 'POST', `/enrollment/${token}/password`, {
      body: { password: 'a-long-enough-password' },
    });
    const { totpUri } = await json<{ totpUri: string }>(pw);
    const cookie = mergeCookies('', pw);
    // Not yet usable for staff routes.
    expect((await call(t, 'GET', '/me', { cookie })).status).toBe(403);
    const secret = new URL(totpUri).searchParams.get('secret') ?? '';
    const verify = await t.app.request(`/enrollment/${token}/verify`, {
      method: 'POST',
      headers: { origin: 'http://localhost:5173', 'content-type': 'application/json', cookie },
      body: JSON.stringify({ code: totp(secret, { nowMs: Date.now() }) }),
    });
    expect(verify.status).toBe(200);
    const session = mergeCookies(cookie, verify);
    const me = await json<{ actor: { team: string; roles: string[]; email: string } }>(
      await call(t, 'GET', '/me', { cookie: session }),
    );
    expect(me.actor).toMatchObject({
      team: 'guest_comm_de_at',
      roles: ['lead'],
      email: 'mira.koch@arbio.example',
    });
    expect((await call(t, 'GET', `/enrollment/${token}`)).status).toBe(404);
  });

  it('the CLI endpoint needs the admin signature', async () => {
    const res = await call(t, 'POST', '/admin/staff/create', {
      body: { email: 'x@arbio.example', name: 'X', team: 'finops' },
    });
    expect(res.status).toBe(401);
  });
});

describe('restart survives (durable store, rebuilt dedupe)', () => {
  it('a new API on the same database keeps tickets and links; a replayed extraction opens nothing', async () => {
    const database = await createTestDatabase();
    const first = await createStationApp({ database });
    const cookie = await staffSession(first, LENA);
    const payload = {
      schemaVersion: 1,
      extractionId: 'restart-ext-1',
      conversationId: 'conv-restart',
      reservationId: ANNA,
      reportedAt: first.clock.now().toISOString(),
      language: 'en',
      category: 'equipment',
      title: 'Oven broken',
      summary: 'The oven does not heat',
      suggestedPriority: 'medium',
      confidence: 0.9,
      guestConfirmed: true,
    };
    const opened = await json<{ ticketId: string }>(
      await signedPost(first, '/intake/guest-case', payload),
      202,
    );
    await link(first, cookie, ANNA);

    const second = await createStationApp({ database });
    const lena2 = await staffSession(second, { ...LENA, staffId: 'lena.hartmann.two' });
    const list = await json<TicketList>(await call(second, 'GET', '/tickets', { cookie: lena2 }));
    expect(list.data.map((r) => r.ticketId)).toEqual([opened.ticketId]);
    second.clock.advanceMinutes(2);
    const again = await json<{ ticketId: string; duplicate: boolean }>(
      await signedPost(second, '/intake/guest-case', payload),
    );
    expect(again).toMatchObject({ ticketId: opened.ticketId, duplicate: true });
    expect(await second.holder.current().tickets()).toHaveLength(1);
    const { links } = await json<{ links: unknown[] }>(
      await call(second, 'GET', `/guest-links?reservationId=${ANNA}`, { cookie: lena2 }),
    );
    expect(links).toHaveLength(1);
    await second.close();
  });
});
