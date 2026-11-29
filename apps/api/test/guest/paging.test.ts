import { describe, expect, it } from 'vitest';
import { guestPage } from '../../src/guest/index.js';

describe('guest cursors', () => {
  it.each(['null', '[]', '42', '"cursor"', '{}', '{'])(
    'rejects malformed cursor JSON %s',
    (raw) => {
      const cursor = Buffer.from(raw).toString('base64url');
      expect(() => guestPage([], { cursor }, { list: 'cases', reservationId: 'rsv-test' })).toThrow(
        expect.objectContaining({ type: 'cursor_invalid', status: 400 }),
      );
    },
  );
});
