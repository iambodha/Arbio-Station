import { ApiClientError } from '@arbio-station/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { getAuth, initAuth } from '../auth/session';
import { FakeXhr } from '../test/fakeXhr';
import { tokenFor } from '../test/fixtures';
import { checkPhoto, photoType, uploadPhoto } from './upload';

const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type });
const xhr = () => FakeXhr.instances.at(-1)!;
const opts = (onProgress?: (n: number) => void) => ({ createXhr: () => new FakeXhr() as unknown as XMLHttpRequest, ...(onProgress ? { onProgress } : {}) });

afterEach(() => {
  FakeXhr.instances = [];
});

describe('photo checks', () => {
  it('accepts the API types (and HEIF/empty-type HEIC from iPhones)', () => {
    expect(photoType(file('a.jpg', 'image/jpeg'))).toBe('image/jpeg');
    expect(photoType(file('a.heif', 'image/heif'))).toBe('image/heic');
    expect(photoType(file('IMG_1.HEIC', ''))).toBe('image/heic');
    expect(photoType(file('a.gif', 'image/gif'))).toBeNull();
    expect(checkPhoto(file('a.pdf', 'application/pdf'))).toBe('type');
    expect(checkPhoto(file('a.png', 'image/png', 11 * 1024 * 1024))).toBe('size');
    expect(checkPhoto(file('a.png', 'image/png'))).toBeNull();
  });
});

describe('uploadPhoto', () => {
  it('POSTs the raw bytes with the guest token, content type and file name, and reports progress', async () => {
    const token = tokenFor('rsv-000000000001');
    initAuth(token);
    const seen: number[] = [];
    const f = file('kitchen tap.jpg', 'image/jpeg');
    const p = uploadPhoto(f, opts((n) => seen.push(n)));
    const x = xhr();
    expect(x.method).toBe('POST');
    expect(x.url).toBe('/api/guest/attachments');
    expect(x.headers).toMatchObject({ authorization: `Bearer ${token}`, 'content-type': 'image/jpeg', 'x-file-name': 'kitchen%20tap.jpg' });
    expect(x.body).toBe(f);
    x.progress(500, 1000);
    x.respond(201, { attachmentId: 'att-1', url: '/attachments/att-1' });
    await expect(p).resolves.toMatchObject({ attachmentId: 'att-1' });
    expect(seen).toEqual([0.5, 1]);
  });

  it('turns API errors into ApiClientError and a 401 ends access', async () => {
    initAuth(tokenFor('rsv-000000000001'));
    const p = uploadPhoto(file('a.png', 'image/png'), opts());
    xhr().respond(413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'too big' } });
    await expect(p).rejects.toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });

    const q = uploadPhoto(file('a.png', 'image/png'), opts());
    xhr().respond(401, { error: { code: 'GUEST_TOKEN_EXPIRED', message: 'expired' } });
    await expect(q).rejects.toBeInstanceOf(ApiClientError);
    expect(getAuth().problem).toBe('expired');
  });

  it('network failure rejects; wrong files never leave the browser', async () => {
    initAuth(tokenFor('rsv-000000000001'));
    const p = uploadPhoto(file('a.png', 'image/png'), opts());
    xhr().fail();
    await expect(p).rejects.toMatchObject({ code: 'NETWORK' });
    const before = FakeXhr.instances.length;
    await expect(uploadPhoto(file('a.gif', 'image/gif'), opts())).rejects.toMatchObject({ status: 415 });
    expect(FakeXhr.instances.length).toBe(before);
  });
});
