// TODO(connect): S3 later
import type { UploadClient } from '../types';
import { latency } from './store';

const MAX = 800;

/** Persisted state can't hold blob: URLs (dead after reload), so images become small JPEG data URLs. Falls back to blob where canvas is unavailable. */
async function imageUrl(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return URL.createObjectURL(file);
  }
}

let n = 0;
export const mockUpload: UploadClient = {
  async upload(file) {
    await latency();
    const kind = file.type.startsWith('video') ? 'video' : 'image';
    // ponytail: video keeps a session-only blob URL (too big for localStorage); S3 replaces this.
    return { id: `upl-${++n}`, url: kind === 'image' ? await imageUrl(file) : URL.createObjectURL(file), kind, name: file.name };
  },
};
