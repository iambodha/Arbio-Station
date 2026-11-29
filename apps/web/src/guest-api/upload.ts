import { GuestApiError } from './errors';
import { createAttachment } from './guest';
import { newIdempotencyKey } from './ids';

/**
 * Problem photos (G-007): announce the file on the conversation (POST
 * /v1/conversations/{id}/attachments with type, size and sha256) → PUT the bytes to the short-lived
 * signed URL with the headers Station returned → reference the attachment id in the turn.
 * The PUT goes to object storage: it never carries the guest token.
 * (Upload progress/limits from Myron's apps/guest/src/api/upload.ts; transport replaced.)
 */

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PUT_TIMEOUT_MS = 120_000;
const OP = 'uploadAttachmentBytes';

/** The content type to send, or null when we would refuse the file. iPhones may say heif or nothing. */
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
  if (file.size > MAX_PHOTO_BYTES || file.size < 1) return 'size';
  return null;
}

export async function sha256Hex(file: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new GuestApiError({ status: 0, type: 'invalid_request', operationId: OP, detail: 'No WebCrypto in this browser.' });
  const digest = await subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type XhrLike = Pick<
  XMLHttpRequest,
  'open' | 'setRequestHeader' | 'send' | 'abort' | 'status' | 'upload' | 'onload' | 'onerror' | 'onabort' | 'ontimeout' | 'timeout'
>;

export interface UploadOptions {
  /** 0..1 */
  onProgress?(fraction: number): void;
  signal?: AbortSignal;
  /** One key per photo, reused when the guest retries that photo. */
  idempotencyKey?: string;
  /** For tests. */
  createXhr?: () => XhrLike;
  hash?: (file: Blob) => Promise<string>;
}

/** PUT with progress (fetch cannot report upload progress). */
export function putBytes(url: string, headers: Record<string, string>, file: Blob, opts: UploadOptions = {}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = opts.createXhr?.() ?? new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.timeout = PUT_TIMEOUT_MS;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        opts.onProgress?.(1);
        resolve();
      } else reject(new GuestApiError({ status: xhr.status, type: 'http_error', operationId: OP }));
    };
    xhr.onerror = () => reject(new GuestApiError({ status: 0, type: 'network', operationId: OP }));
    xhr.ontimeout = () => reject(new GuestApiError({ status: 0, type: 'timeout', operationId: OP }));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** Uploads one photo to the conversation and resolves with its attachment id. */
export async function uploadPhoto(conversationId: string, file: File, opts: UploadOptions = {}): Promise<string> {
  const mediaType = photoType(file);
  if (!mediaType) throw new GuestApiError({ status: 415, type: 'unsupported_media_type', operationId: OP });
  if (file.size > MAX_PHOTO_BYTES) throw new GuestApiError({ status: 413, type: 'payload_too_large', operationId: OP });
  const sha256 = await (opts.hash ?? sha256Hex)(file);
  opts.signal?.throwIfAborted();
  const { attachment, upload } = await createAttachment(
    conversationId,
    { purpose: 'problem_photo', mediaType, sizeBytes: file.size, sha256 },
    opts.idempotencyKey ?? newIdempotencyKey(),
  );
  await putBytes(upload.url, upload.headers, file, opts);
  return attachment.id;
}
