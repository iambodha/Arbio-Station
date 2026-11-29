import { useCallback, useEffect, useRef, useState } from 'react';
import { isNotImplemented } from '../../guest-api/errors';
import { newIdempotencyKey } from '../../guest-api/ids';
import { checkPhoto, type PhotoProblem, type UploadOptions, uploadPhoto } from '../../guest-api/upload';

export type Photo = {
  key: string;
  file: File;
  preview: string | null;
  status: 'uploading' | 'done' | 'failed' | 'invalid' | 'unavailable';
  progress: number;
  attachmentId: string | null;
  problem: PhotoProblem | 'upload' | 'not_available' | null;
  /** One Idempotency-Key per photo: a retry announces the same upload again, not a new one. */
  idempotencyKey: string;
};

export type Uploader = (conversationId: string, file: File, opts: UploadOptions) => Promise<string>;

export const MAX_PHOTOS = 6;
let seq = 0;

const preview = (f: File) => {
  try {
    return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : null;
  } catch {
    return null;
  }
};

/**
 * Photos for a report (Myron's progress / retry / remove UI): each photo uploads as soon as it is
 * picked: announce on the report's conversation, then PUT to the signed URL, with progress. Failed
 * uploads stay in the list with Retry and Remove; invalid files are refused here; a 501 says the
 * upload is not available yet.
 */
export function usePhotoUploads(conversationId: () => Promise<string>, upload: Uploader = uploadPhoto) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  const conversation = useRef(conversationId);
  conversation.current = conversationId;
  const patch = (key: string, p: Partial<Photo>) => setPhotos((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const start = useCallback(
    (photo: Pick<Photo, 'key' | 'file' | 'idempotencyKey'>) => {
      const ctl = new AbortController();
      aborts.current.set(photo.key, ctl);
      patch(photo.key, { status: 'uploading', progress: 0, problem: null });
      conversation
        .current()
        .then((id) =>
          upload(id, photo.file, { signal: ctl.signal, idempotencyKey: photo.idempotencyKey, onProgress: (progress) => patch(photo.key, { progress }) }),
        )
        .then(
          (attachmentId) => patch(photo.key, { status: 'done', progress: 1, attachmentId }),
          (e: unknown) => {
            if (ctl.signal.aborted) return;
            if (isNotImplemented(e)) patch(photo.key, { status: 'unavailable', problem: 'not_available' });
            else patch(photo.key, { status: 'failed', problem: 'upload' });
          },
        );
    },
    [upload],
  );

  const add = (files: Iterable<File>) => {
    const all = [...files];
    const room = MAX_PHOTOS - photos.length;
    const picked = all.slice(0, Math.max(0, room));
    const added: Photo[] = picked.map((file) => {
      const problem = checkPhoto(file);
      return {
        key: `p${++seq}`,
        file,
        preview: problem ? null : preview(file),
        progress: 0,
        attachmentId: null,
        status: problem ? 'invalid' : 'uploading',
        problem,
        idempotencyKey: newIdempotencyKey(),
      };
    });
    setPhotos((list) => [...list, ...added]);
    for (const p of added) if (p.status === 'uploading') start(p);
    return picked.length < all.length;
  };

  const remove = (key: string) => {
    aborts.current.get(key)?.abort();
    aborts.current.delete(key);
    setPhotos((list) => {
      const gone = list.find((x) => x.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return list.filter((x) => x.key !== key);
    });
  };

  const retry = (key: string) => {
    const p = photos.find((x) => x.key === key);
    if (p && p.status === 'failed') start(p);
  };

  useEffect(
    () => () => {
      for (const c of aborts.current.values()) c.abort();
    },
    [],
  );

  return {
    photos,
    add,
    remove,
    retry,
    uploading: photos.some((p) => p.status === 'uploading'),
    blocked: photos.some((p) => p.status === 'failed' || p.status === 'invalid' || p.status === 'unavailable'),
    attachmentIds: photos.flatMap((p) => (p.attachmentId ? [p.attachmentId] : [])),
  };
}
