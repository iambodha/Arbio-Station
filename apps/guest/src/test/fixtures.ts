/**
 * Test doubles only. Never imported by product code (src/test/noLeak.test.ts checks the build).
 * Shapes follow packages/api-client/src/contracts.ts.
 */
import type { GuestRequest, GuestStay, GuestTicket, GuestTicketDetail } from '@arbio-station/api-client';

type StayOver = {
  reservationId?: string;
  guest?: Partial<GuestStay['guest']>;
  stay?: Partial<GuestStay['stay']>;
  unit?: Partial<GuestStay['unit']>;
  contacts?: GuestStay['contacts'];
};

export function stayFixture(over: StayOver = {}): GuestStay {
  return {
    reservationId: over.reservationId ?? 'rsv-000000000001',
    guest: { firstName: 'Test', language: 'en', guests: 2, ...over.guest },
    stay: {
      checkIn: '2026-11-26', checkOut: '2026-11-30', checkInTime: '15:00', checkOutTime: '11:00', nights: 4, status: 'in_house',
      ...over.stay,
    },
    unit: {
      unitId: 'unt-000000000001', name: 'Test Flat', address: 'Teststraße 1', city: 'Berlin', timeZone: 'Europe/Berlin', floor: '2',
      wifi: { ssid: 'TestNet', password: 'test-password' }, checkInSteps: ['Open the street door.'], houseRules: ['No parties.'],
      amenities: [{ name: 'Washer', status: 'ok' }],
      ...over.unit,
    },
    contacts: over.contacts ?? [{ label: 'Arbio guest line', phone: '+49 30 0000000' }],
  };
}

export function ticketFixture(over: Partial<GuestTicket> = {}): GuestTicket {
  return {
    ticketId: 'cas-test-1', category: 'heating_hot_water', status: 'received', headline: 'We received your report.',
    nextStep: 'We will update you soon.', timeWindow: null, tips: [], question: null, language: 'en',
    createdAt: '2026-11-28T08:00:00.000Z', updatedAt: '2026-11-28T08:00:00.000Z', ...over,
  };
}

export function ticketDetailFixture(over: Partial<GuestTicketDetail> = {}): GuestTicketDetail {
  return { ...ticketFixture(over), history: [], attachments: [], ...over };
}

export function requestFixture(over: Partial<GuestRequest> = {}): GuestRequest {
  return {
    requestId: 'req-test-1', kind: 'guest_requests_late_checkout', ticketId: null, status: 'received',
    details: { requestedTime: '13:00' }, createdAt: '2026-11-28T08:00:00.000Z', updatedAt: '2026-11-28T08:00:00.000Z', ...over,
  };
}

/** A syntactically valid (unsigned) JWT whose `sub` is the reservation. The API is faked in tests. */
export function tokenFor(reservationId: string): string {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: reservationId, scope: 'guest' })}.c2lnbmF0dXJlLXRlc3Q`;
}
