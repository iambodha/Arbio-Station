import type { GuestNotification, GuestStay } from '@arbio-station/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDevProxy } from '../../vite.config';
import { GuestApiError } from '../guest-api/errors';
import { guestCache, KEYS } from '../guest-api/queries';
import { setLocale, t } from '../i18n/i18n';
import { StayContext } from '../StayContext';
import { caseFixture } from '../test/fixtures';
import { ChatLine, chatAuthorLabel } from '../ui/ChatLine';
import { hasDedicatedArbioPhone, NotYet } from '../ui/NotYet';
import { activeTabForPathname } from '../ui/Sidebar';
import Home, { homeQuickReplyKinds } from './Home';
import { backupCodeErrorKey } from './home/BackupCode';
import { formatTimeWindowDisplay } from './IssueDetail';
import { markUnreadNotificationsOnce } from './NotificationsPanel';
import { isTurnOutcomePending } from './ReportProblem';
import { formatRequestNights, isValidStayRequestDate } from './Requests';
import Stay, { shouldShowBackupCode, wifiEmptyMessageKey } from './Stay';

const makeStay = (overrides: Partial<GuestStay> = {}): GuestStay => ({
  reservationId: 'rsv-3eeb36b503f1',
  guestFirstName: 'Anna',
  language: 'en',
  stage: 'in_stay',
  property: { name: 'Arbio Mitte', addressLine: 'Torstr. 1', city: 'Berlin' },
  unit: { name: 'Studio 4', floorInfo: '3. OG' },
  timeZone: 'Europe/Berlin',
  checkIn: { date: '2026-11-27', time: '15:00', at: '2026-11-27T14:00:00.000Z' },
  checkOut: { date: '2026-11-30', time: '11:00', at: '2026-11-30T10:00:00.000Z' },
  checkInSteps: [{ order: 1, title: 'Open **Nuki lock**', instructions: 'Walk to **3. OG links**.' }],
  access: { method: 'smart_lock', codeDelivery: 'before_arrival_message', backupCodeAvailable: true },
  wifi: { networkName: 'Arbio-Guest', password: 'test-wifi-value' },
  houseRules: [],
  guide: [],
  support: { emergencyPhone: '112', channels: ['voice', 'web_chat'] },
  ...overrides,
});

const renderWithStay = (stay: GuestStay, node: React.ReactNode) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/s/${stay.reservationId}`]}>
      <StayContext.Provider value={{ stay, reservationId: stay.reservationId, base: `/s/${stay.reservationId}` }}>
        {node}
      </StayContext.Provider>
    </MemoryRouter>,
  );

describe('Guest portal UI, navigation, auth & i18n fixes', () => {
  beforeEach(() => {
    setLocale('en');
    guestCache.clear();
  });

  it('Stay renders BackupCode when backupCodeAvailable is true even if codeDelivery is not backup_code_reveal, and renders bold steps + post_stay Wi-Fi copy', () => {
    expect(shouldShowBackupCode({ method: 'smart_lock', codeDelivery: 'before_arrival_message', backupCodeAvailable: true })).toBe(true);
    expect(shouldShowBackupCode({ method: 'smart_lock', codeDelivery: 'before_arrival_message', backupCodeAvailable: false })).toBe(false);
    expect(shouldShowBackupCode({ method: 'key_box', codeDelivery: 'backup_code_reveal', backupCodeAvailable: false })).toBe(true);

    const inStayHtml = renderWithStay(makeStay(), <Stay />);
    expect(inStayHtml).toContain('Show backup code');
    expect(inStayHtml).toContain('<strong>Nuki lock</strong>');
    expect(inStayHtml).toContain('<strong>3. OG links</strong>');

    expect(wifiEmptyMessageKey('pre_arrival')).toBe('stay.wifi.later');
    expect(wifiEmptyMessageKey('post_stay')).toBe('stay.wifi.ended');
    const postStayHtml = renderWithStay(makeStay({ stage: 'post_stay', wifi: null }), <Stay />);
    expect(postStayHtml).toContain('Wi-Fi details are no longer available after check-out.');
    expect(postStayHtml).not.toContain(t('stay.steps.none'));
  });

  it('BackupCode differentiates 403 window/approval/conflict errors from 429 rate limits', () => {
    expect(
      backupCodeErrorKey(new GuestApiError({ status: 403, type: 'backup_code_window_closed', operationId: 'revealBackupCode' }), 'pre_arrival'),
    ).toBe('stay.backup.notCheckedIn');
    expect(
      backupCodeErrorKey(
        new GuestApiError({ status: 403, type: 'policy_denied', operationId: 'revealBackupCode', detail: 'Codes are released only from the arrival day until check-out' }),
        'pre_arrival',
      ),
    ).toBe('stay.backup.notCheckedIn');
    expect(
      backupCodeErrorKey(
        new GuestApiError({ status: 403, type: 'policy_denied', operationId: 'revealBackupCode', detail: 'Codes are released only from the arrival day until check-out' }),
        'post_stay',
      ),
    ).toBe('stay.backup.windowClosed');
    expect(
      backupCodeErrorKey(
        new GuestApiError({ status: 403, type: 'policy_denied', operationId: 'revealBackupCode', detail: 'A person must approve the backup code release first' }),
        'in_stay',
      ),
    ).toBe('stay.backup.denied');
    expect(
      backupCodeErrorKey(new GuestApiError({ status: 429, type: 'rate_limited', operationId: 'revealBackupCode' }), 'in_stay'),
    ).toBe('stay.backup.rateLimited');
  });

  it('NotYet hides "Call Arbio: 112" when emergencyPhone is 112 and shows dedicated Arbio numbers', () => {
    expect(hasDedicatedArbioPhone(null)).toBe(false);
    expect(hasDedicatedArbioPhone('112')).toBe(false);
    expect(hasDedicatedArbioPhone(' 112 ')).toBe(false);
    expect(hasDedicatedArbioPhone('+49 30 5550199')).toBe(true);

    const html112 = renderWithStay(makeStay({ support: { emergencyPhone: '112', channels: ['web_chat'] } }), <NotYet />);
    expect(html112).not.toContain('Call Arbio: 112');

    const htmlReal = renderWithStay(makeStay({ support: { emergencyPhone: '+49 30 5550199', channels: ['web_chat'] } }), <NotYet />);
    expect(htmlReal).toContain('Call Arbio: +49 30 5550199');
  });

  it('Home shows "Answer question" linking to /s/:id/issues/:caseId instead of "Talk to a person" when waiting on guest', () => {
    const waitingCase = caseFixture({
      caseId: 'cas_waiting001',
      status: 'waiting_for_you',
      nextStep: 'Please reply to our question.',
      needsGuestAction: true,
      allowedReplies: ['add_info', 'request_human'],
    });
    expect(homeQuickReplyKinds(waitingCase)).toEqual([]);
    guestCache.setData(KEYS.cases, [waitingCase]);
    const html = renderWithStay(makeStay(), <Home />);
    expect(html).toContain('Answer question');
    expect(html).toContain('/s/rsv-3eeb36b503f1/issues/cas_waiting001');
    expect(html).not.toContain('Talk to a person');
  });

  it('IssueDetail formats timeWindow.until alongside timeWindow.text instead of suppressing until', () => {
    const out = formatTimeWindowDisplay(
      { until: '2026-11-29T14:00:00.000Z', text: 'Next update expected by this time.' },
      'Europe/Berlin',
      t,
    );
    expect(out.prefix).toBe('Next update expected by this time.');
    expect(out.timeLabel).toContain('29 Nov');
    expect(out.timeLabel).toContain('15:00');
  });

  it('ReportProblem & Emergency treat ack.processing === "failed" as pending/retryable', () => {
    const baseAck = {
      accepted: true as const,
      conversationId: 'cnv_00000001',
      turnId: 'trn_00000001',
      revision: 1,
      duplicate: false,
      acceptedAt: '2026-11-29T08:00:00.000Z',
      runId: null,
      caseIds: [],
      problemIds: [],
      nextCursor: '0',
      acknowledgement: null,
    };
    expect(isTurnOutcomePending({ kind: 'accepted', ack: { ...baseAck, processing: 'failed' } })).toBe(true);
    expect(isTurnOutcomePending({ kind: 'accepted', ack: { ...baseAck, processing: 'done' } })).toBe(false);
    expect(isTurnOutcomePending({ kind: 'pending' })).toBe(true);
  });

  it('Requests enforces stay date bounds and pluralizes 1 night vs N nights across en/de/it/fr', () => {
    expect(isValidStayRequestDate('', '2026-11-27', '2026-11-30')).toBe(false);
    expect(isValidStayRequestDate('2026-11-26', '2026-11-27', '2026-11-30')).toBe(false);
    expect(isValidStayRequestDate('2026-12-01', '2026-11-27', '2026-11-30')).toBe(false);
    expect(isValidStayRequestDate('2026-11-28', '2026-11-27', '2026-11-30')).toBe(true);

    setLocale('en');
    expect(formatRequestNights(1, t)).toBe('1 night');
    expect(formatRequestNights(2, t)).toBe('2 nights');
    setLocale('de');
    expect(formatRequestNights(1, t)).toBe('1 Nacht');
    expect(formatRequestNights(3, t)).toBe('3 Nächte');
    setLocale('it');
    expect(formatRequestNights(1, t)).toBe('1 notte');
    expect(formatRequestNights(2, t)).toBe('2 notti');
    setLocale('fr');
    expect(formatRequestNights(1, t)).toBe('1 nuit');
    expect(formatRequestNights(2, t)).toBe('2 nuits');
  });

  it('NotificationsPanel marks each unread notification ONCE across re-renders', async () => {
    const items: GuestNotification[] = [
      { id: 'ntf_00000001', kind: 'case_update', title: 'A', body: '', caseId: null, createdAt: '2026-11-29T08:00:00Z', readAt: null },
      { id: 'ntf_00000002', kind: 'stay_info', title: 'B', body: '', caseId: null, createdAt: '2026-11-29T08:01:00Z', readAt: null },
      { id: 'ntf_00000003', kind: 'safety', title: 'C', body: '', caseId: null, createdAt: '2026-11-29T08:02:00Z', readAt: null },
    ];
    guestCache.setData(KEYS.notifications, items);
    const marked = new Set<string>();
    const keys = new Map<string, string>();
    const markRead = vi.fn(async () => ({}));

    // Simulate StrictMode + per-item cache update re-runs while requests are in flight
    markUnreadNotificationsOnce(items, marked, keys, markRead);
    markUnreadNotificationsOnce(items, marked, keys, markRead);
    markUnreadNotificationsOnce([{ ...items[0]!, readAt: '2026-11-29T08:03:00Z' }, items[1]!, items[2]!], marked, keys, markRead);

    expect(markRead).toHaveBeenCalledTimes(3);
  });

  it('Sidebar highlights More on history/device/roadmap, ChatLine supports ai author & voice states, and Vite proxy has defaults', () => {
    for (const sub of ['more', 'stay', 'station', 'settings', 'emergency', 'history', 'device', 'roadmap']) {
      expect(activeTabForPathname(`/s/rsv-3eeb36b503f1/${sub}`), sub).toBe('more');
    }
    expect(chatAuthorLabel('ai', t)).toBe('Station (AI)');
    const chatHtml = renderToStaticMarkup(<ChatLine placeholder="Ask" onSubmit={() => {}} onMic={() => {}} micPaused />);
    expect(chatHtml).toContain('Voice paused');

    const proxy = buildDevProxy({});
    expect(proxy['/v1']?.target).toBe('http://localhost:8787');
    expect(proxy['/api/sessions']?.target).toBe('http://localhost:3001');
    expect(proxy['/api/health']?.target).toBe('http://localhost:3001');
    expect(proxy['/ws']?.target).toBe('ws://localhost:3001');
    expect(proxy['/ws']?.ws).toBe(true);
  });
});
