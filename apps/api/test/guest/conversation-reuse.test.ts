import { describe, expect, it } from 'vitest';
import { reusableConversation } from '../../src/guest/routes.js';

const row = (id: string, status: string, channel: string) => ({
  id,
  status,
  conversation: { channel },
});

describe('guest request conversation reuse', () => {
  it('reuses only an active web_chat conversation, never voice, ended or handed-off ones', () => {
    const rows = [
      row('voice', 'active', 'voice'),
      row('ended', 'ended', 'web_chat'),
      row('handed', 'handed_off', 'web_chat'),
      row('ok', 'active', 'web_chat'),
    ];
    expect(reusableConversation(rows)?.id).toBe('ok');
    expect(reusableConversation(rows.slice(0, 3))).toBeUndefined();
  });
});
