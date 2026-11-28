import { mockDevice } from './mock/device';
import { mockHistory } from './mock/history';
import { mockNotices } from './mock/notices';
import { emitNotifications, mockNotifications } from './mock/notifications';
import { mockRequests } from './mock/requests';
import { resetAllStores } from './mock/store';
import { mockTickets } from './mock/tickets';
import { mockUpload } from './mock/upload';

// Mocks only for now; swap per client when the real services land (see TODO(connect) in each mock).
export const clients = {
  tickets: mockTickets, requests: mockRequests, notices: mockNotices, history: mockHistory,
  device: mockDevice, upload: mockUpload, notifications: mockNotifications,
};

/** Clears demo state ('arbio.*' keys, except the demo clock) and reseeds. */
export function resetDemo(): void {
  try {
    if (typeof localStorage !== 'undefined')
      for (const k of Object.keys(localStorage)) if (k.startsWith('arbio.') && k !== 'arbio.demoNow') localStorage.removeItem(k);
  } catch { /* storage blocked */ }
  resetAllStores();
  emitNotifications();
}
