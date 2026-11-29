import type { AppContext } from '../context.js';
import { ApiError } from '../errors.js';

/** 10 MB per file (CONTRACTS.md §1, §5); the body-limit middleware enforces it on the stream. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const;
const STAFF_TYPES = [...IMAGE_TYPES, 'application/pdf'] as const;

/** The file starts like its declared type (a mislabelled upload is refused). */
const looksLike = (contentType: string, b: Uint8Array): boolean => {
  const at = (i: number) => b[i] ?? -1;
  switch (contentType) {
    case 'image/jpeg':
      return at(0) === 0xff && at(1) === 0xd8;
    case 'image/png':
      return at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47;
    case 'image/webp':
      return at(0) === 0x52 && at(1) === 0x49 && at(8) === 0x57 && at(9) === 0x45;
    case 'image/heic':
      return at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70;
    case 'application/pdf':
      return at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46;
    default:
      return false;
  }
};

export interface Upload {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly kind: 'photo' | 'file';
  readonly fileName: string | null;
}

/** Reads a raw upload body: allowed type, magic bytes, size; an optional x-file-name. */
export const readUpload = async (c: AppContext, who: 'staff' | 'guest'): Promise<Upload> => {
  const contentType =
    (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const allowed: readonly string[] = who === 'staff' ? STAFF_TYPES : IMAGE_TYPES;
  if (!allowed.includes(contentType)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', `Allowed types: ${allowed.join(', ')}`);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength === 0) throw new ApiError(400, 'BAD_REQUEST', 'Empty upload');
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Files are limited to 10 MB');
  }
  if (!looksLike(contentType, bytes)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'The file content does not match its type');
  }
  let fileName: string | null = null;
  const raw = c.req.header('x-file-name');
  if (raw) {
    try {
      fileName = decodeURIComponent(raw)
        .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
        .slice(0, 120);
    } catch {
      fileName = null;
    }
  }
  return {
    bytes,
    contentType,
    kind: contentType.startsWith('image/') ? 'photo' : 'file',
    fileName: fileName || null,
  };
};
