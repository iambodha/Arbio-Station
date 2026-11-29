import type { GuestCase } from '@arbio-station/contracts';

export const caseFixture = (overrides: Partial<GuestCase> = {}): GuestCase => ({
  caseId: 'cas_aaaaaaaa01', topic: 'Leaking tap', headline: 'We are checking your report.',
  nextStep: 'We will update you here.', timeWindow: null,
  status: 'received', openedAt: '2026-11-28T08:00:00.000Z', updatedAt: '2026-11-28T08:00:00.000Z',
  needsGuestAction: false, allowedReplies: [],
  ...overrides,
});
