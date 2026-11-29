import type { DeliveryResult, Notifier, OutboundMessage } from '@arbio-station/notify';
import type { BlobStore } from '../../src/blobs/blob-store.js';

/** Test double: blobs in memory. */
export const memoryBlobStore = (): BlobStore & { readonly size: () => number } => {
  const blobs = new Map<string, Uint8Array>();
  return {
    put: async (id, bytes) => {
      blobs.set(id, bytes);
    },
    get: async (id) => blobs.get(id) ?? null,
    size: () => blobs.size,
  };
};

/** Test double: records every message; delivers (or not) as told. */
export const recordingNotifier = (
  result: (m: OutboundMessage) => DeliveryResult = () => ({
    delivered: true,
    channel: 'test',
    providerId: null,
  }),
): Notifier & { readonly sent: OutboundMessage[] } => {
  const sent: OutboundMessage[] = [];
  return {
    channel: 'test',
    sent,
    send: async (m) => {
      sent.push(m);
      return result(m);
    },
  };
};
