import { ApiClientError, type Attachment, joinUrl } from '@arbio-station/api-client';
import { getAuth, reportUnauthorized } from '../auth/session';
import { API_URL } from '../config';

/** What POST /guest/attachments accepts (docs/product/CONTRACTS.md §5). */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** The content type to send, or null when the API would refuse the file. iPhones may say heif or nothing. */
export function photoType(file: Pick<File, 'type' | 'name'>): string | null {
  const type = file.type.toLowerCase();
  if ((PHOTO_TYPES as readonly string[]).includes(type)) return type;
  if (type === 'image/jpg') return 'image/jpeg';
  if (type === 'image/heif' || (type === '' && /\.hei[cf]$/i.test(file.name))) return 'image/heic';
  return null;
}

export type PhotoProblem = 'type' | 'size';
export function checkPhoto(file: Pick<File, 'type' | 'name' | 'size'>): PhotoProblem | null {
  if (!photoType(file)) return 'type';
  if (file.size > MAX_PHOTO_BYTES) return 'size';
  return null;
}

type XhrLike = Pick<
  XMLHttpRequest,
  'open' | 'setRequestHeader' | 'send' | 'abort' | 'status' | 'responseText' | 'upload' | 'onload' | 'onerror' | 'onabort' | 'ontimeout' | 'timeout'
>;

export interface UploadOptions {
  /** 0..1 */
  onProgress?(fraction: number): void;
  signal?: AbortSignal;
  /** For tests. */
  createXhr?: () => XhrLike;
}

/**
 * Uploads one photo with progress (fetch cannot report upload progress, so this uses XHR against the
 * same route the api-client's `upload` uses). Resolves with the stored Attachment.
 */
export function uploadPhoto(file: File, opts: UploadOptions = {}): Promise<Attachment> {
  const token = getAuth().token;
  const type = photoType(file);
  if (!token) return Promise.reject(new ApiClientError(401, 'GUEST_TOKEN_MISSING', 'No guest link in this tab'));
  if (!type) return Promise.reject(new ApiClientError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only photos can be uploaded'));
  if (file.size > MAX_PHOTO_BYTES) return Promise.reject(new ApiClientError(413, 'PAYLOAD_TOO_LARGE', 'Photo is larger than 10 MB'));

  return new Promise<Attachment>((resolve, reject) => {
    const xhr = opts.createXhr?.() ?? new XMLHttpRequest();
    const fail = (e: ApiClientError) => {
      reportUnauthorized(e);
      reject(e);
    };
    xhr.open('POST', joinUrl(API_URL, '/guest/attachments'));
    xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.setRequestHeader('content-type', type);
    xhr.setRequestHeader('accept', 'application/json');
    if (file.name) xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300 && body && typeof body === 'object') {
        opts.onProgress?.(1);
        resolve(body as Attachment);
        return;
      }
      const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
      fail(new ApiClientError(xhr.status, err?.code ?? `HTTP_${xhr.status}`, err?.message ?? 'Upload failed', body));
    };
    xhr.onerror = () => fail(new ApiClientError(0, 'NETWORK', 'Upload failed: no connection'));
    xhr.ontimeout = () => fail(new ApiClientError(0, 'TIMEOUT', 'Upload took too long'));
    xhr.onabort = () => reject(new ApiClientError(0, 'ABORTED', 'Upload cancelled'));
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}
