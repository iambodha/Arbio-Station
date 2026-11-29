import type { Attachment } from '@arbio-station/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { checkPhoto, type PhotoProblem, uploadPhoto } from '../../api/upload';

export type Photo = {
  key: string;
  file: File;
  preview: string | null;
  status: 'uploading' | 'done' | 'failed' | 'invalid';
  progress: number;
  attachment: Attachment | null;
  problem: PhotoProblem | 'upload' | null;
};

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
 * Photos for a report: each one uploads to POST /guest/attachments as soon as it is picked, with
 * progress. Failed uploads stay in the list with Retry and Remove; invalid files are refused here.
 */
export function usePhotoUploads(upload: typeof uploadPhoto = uploadPhoto) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  const patch = (key: string, p: Partial<Photo>) => setPhotos((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const start = useCallback(
    (key: string, file: File) => {
      const ctl = new AbortController();
      aborts.current.set(key, ctl);
      patch(key, { status: 'uploading', progress: 0, problem: null });
      upload(file, { signal: ctl.signal, onProgress: (progress) => patch(key, { progress }) }).then(
        (attachment) => patch(key, { status: 'done', progress: 1, attachment }),
        () => {
          if (!ctl.signal.aborted) patch(key, { status: 'failed', problem: 'upload' });
        },
      );
    },
    [upload],
  );

  const add = (files: Iterable<File>) => {
    const room = MAX_PHOTOS - photos.length;
    const picked = [...files].slice(0, Math.max(0, room));
    const added: Photo[] = picked.map((file) => {
      const problem = checkPhoto(file);
      return {
        key: `p${++seq}`, file, preview: problem ? null : preview(file), progress: 0, attachment: null,
        status: problem ? 'invalid' : 'uploading', problem,
      };
    });
    setPhotos((list) => [...list, ...added]);
    for (const p of added) if (p.status === 'uploading') start(p.key, p.file);
    return picked.length < [...files].length;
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
    if (p && p.status === 'failed') start(key, p.file);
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
    blocked: photos.some((p) => p.status === 'failed' || p.status === 'invalid'),
    attachmentIds: photos.flatMap((p) => (p.attachment ? [p.attachment.attachmentId] : [])),
  };
}
