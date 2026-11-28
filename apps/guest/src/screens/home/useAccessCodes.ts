import { CARLOS_CODES, RSV } from '../../clients/mock/seeds';
import type { AccessCodeView } from '../../domain/types';
import { useStay } from '../../StayContext';

/** The stay's codes. TODO(connect): the data pack has none for Carlos, so his invented codes (seeds.ts) are added here until the lock service is wired into toGuestView. */
export function useAccessCodes(): AccessCodeView[] {
  const { stay, reservationId } = useStay();
  return stay.accessCodes.length === 0 && reservationId === RSV.carlos ? CARLOS_CODES : stay.accessCodes;
}
