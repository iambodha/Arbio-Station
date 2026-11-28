// TODO(connect): S3 later
import type { UploadClient } from '../types';
import { latency } from './store';

let n = 0;
export const mockUpload: UploadClient = {
  async upload(file) {
    await latency();
    return { id: `upl-${++n}`, url: URL.createObjectURL(file), kind: file.type.startsWith('video') ? 'video' : 'image', name: file.name };
  },
};
