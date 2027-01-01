import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveFile } from '../../src/server/google/drive.ts';
import { DRIVE_PART, type SiteState } from '../../src/site/protocol.ts';
import { settings } from '../../src/site/settings.ts';
import { FakeGoogle, FOLDER } from '../support/google.ts';
import { CODE, Site } from '../support/site.ts';

/** What the site tells its page about files in Google Drive. How the page uses it is in phone/drive.test.ts. */

let google: FakeGoogle;
let site: Site;
let cookie = '';

const ask = (path: string, init: RequestInit = {}) => fetch(new URL(`claude/drive/v3/${path}`, site.url), { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
const filesOf = (folder: string) => `files?${new URLSearchParams({ q: `'${folder}' in parents and trashed = false` })}`;
const reasonOf = async (response: Response) => {
  const { error } = (await response.json()) as { error: { code: number | string; errors?: Array<{ reason: string }> } };
  return [response.status, error.errors?.[0]?.reason ?? error.code];
};
const partOf = (id: string, numbers: Record<string, number>, init?: RequestInit) =>
  ask(`files/${id}?${new URLSearchParams({ alt: 'media', ...Object.fromEntries(Object.entries(numbers).map(([name, value]) => [name, String(value)])) })}`, init);
const contentsOf = async (response: Response) => Buffer.from(await response.arrayBuffer());
const stateNow = async () => (await (await fetch(new URL('claude', site.url), { headers: { cookie } })).json()) as SiteState;
const film = (more = {}) => google.add({ name: 'Yağmur.mp4', mimeType: 'video/mp4', content: randomBytes(500), isPublic: true, ...more });

beforeEach(async () => {
  google = new FakeGoogle();
  const settings = await google.start();
  site = await Site.start({ ...settings, GOOGLE_API_KEY: '' });
  const opened = await fetch(new URL('claude', site.url), { method: 'POST', body: CODE });
  cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
});

afterEach(async () => {
  await site.stop();
  await google.stop();
});

describe('files in Drive', () => {
  it('are only looked up and sent for those who know the code', async () => {
    const { id } = film();
    expect((await ask(`files/${id}`, { method: 'POST' })).status).toBe(404);
    for (const path of [`files/${id}/download`, 'about', 'files/..%2Fabout', 'drives']) expect((await ask(path)).status).toBe(404);
    cookie = '';
    expect((await ask(`files/${id}`)).status).toBe(401);
    expect((await partOf(id, { from: 0, until: 500, size: 500 })).status).toBe(401);
    expect(google.requests).toEqual([]);
  });

  it('are found without a key', async () => {
    const folder = google.add({ name: 'Köy', mimeType: FOLDER, isPublic: true });
    const { id } = film({ parent: folder.id, isPublic: undefined, modifiedTime: '2026-08-02T09:30:15.000Z' });
    expect(await (await ask(`files/${folder.id}`)).json()).toEqual({ id: folder.id, name: 'Köy', mimeType: FOLDER });
    const file = { ...{ id, name: 'Yağmur.mp4', size: '500', modifiedTime: '2026-08-02T09:30:15.000Z' } };
    expect(await (await ask(`files/${id}`)).json()).toEqual({ ...file, mimeType: 'application/octet-stream' });
    const { files } = (await (await ask(filesOf(folder.id))).json()) as { files: DriveFile[] };
    expect(files).toEqual([{ ...file, mimeType: 'video/mp4', capabilities: { canDownload: true }, thumbnailLink: `https://lh3.googleusercontent.com/d/${id}=w220` }]);
    expect(new Set(google.requests.map(({ method, path }) => `${method} ${path}`))).toEqual(new Set(['HEAD /download', 'GET /embeddedfolderview']));
  });

  it('are asked for with a key where there is one', async () => {
    process.env.GOOGLE_API_KEY = 'test-key';
    const folder = google.add({ name: 'Köy', mimeType: FOLDER, isPublic: true, resourceKey: '0-abc' });
    const { id } = film({ parent: folder.id, isPublic: undefined });
    const headers = { 'x-goog-drive-resource-keys': `${folder.id}/0-abc` };
    expect(await (await ask(filesOf(folder.id), { headers })).json()).toMatchObject({ files: [{ id, name: 'Yağmur.mp4' }] });
    expect(google.requests).toMatchObject([{ method: 'GET', path: '/drive/v3/files', headers: { 'x-goog-api-key': 'test-key', ...headers } }]);
    expect(await reasonOf(await ask(filesOf(folder.id)))).toEqual([404, 'notFound']);
    process.env.GOOGLE_API_KEY = 'outdated-key';
    const refused = await (await ask(`files/${id}`)).text();
    expect(refused).toContain('API_KEY_INVALID');
    expect(refused).not.toContain('outdated-key');
  });

  it('are not mistaken for a page that Google shows instead', async () => {
    const { id } = film();
    const answers = [
      [{ status: 302, location: 'https://accounts.google.com/ServiceLogin?continue=x' }, 404, 'notFound'],
      [{ status: 302, location: 'https://www.google.com/sorry/index?continue=x' }, 429, 'rateLimitExceeded'],
      [{ status: 429 }, 429, 'rateLimitExceeded'],
      [{ status: 500 }, 500, 'backendError'],
      [{ reason: 'page' }, 403, 'downloadQuotaExceeded'],
    ] as const;
    for (const [fault, ...expected] of answers) {
      google.faults = [{ path: `id=${id}`, times: 2, ...fault }];
      expect(await reasonOf(await ask(`files/${id}`))).toEqual(expected);
    }
    // No request has followed Google anywhere else.
    expect(new Set(google.requests.map(({ path }) => path))).toEqual(new Set(['/download', '/embeddedfolderview']));
  });

  it('are not silently missing when the page of a folder looks different one day', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const folder = google.add({ name: 'Köy', mimeType: FOLDER, isPublic: true });
    expect(await (await ask(filesOf(folder.id))).json()).toEqual({ files: [] });
    expect(warning).not.toHaveBeenCalled();
    film({ parent: folder.id });
    google.faults = [{ path: '/embeddedfolderview', times: 1, reason: 'page' }];
    expect(await reasonOf(await ask(filesOf(folder.id)))).toEqual([502, 'backendError']);
    expect(warning).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('<script>'));
  });

  it('are found although Google does not answer every time', async () => {
    const folder = google.add({ name: 'Köy', mimeType: FOLDER, isPublic: true });
    const [first, second] = ['1.mp4', '2.mp4'].map((name) => film({ name, parent: folder.id, isPublic: undefined }));
    google.faults = [
      { path: '/embeddedfolderview', times: 1, isSilent: true },
      { path: `/download?id=${first!.id}`, times: 1, isSilent: true },
      { path: `/download?id=${second!.id}`, times: 1, status: 503 },
    ];
    const sizes = async () => ((await (await ask(filesOf(folder.id))).json()) as { files: DriveFile[] }).files.map(({ size }) => size);
    expect(await sizes()).toEqual(['500', '500']);
    google.faults = [{ path: `/download?id=${first!.id}`, times: 2, isSilent: true }];
    expect(await sizes()).toEqual([undefined, '500']);
    google.faults = [{ path: '/embeddedfolderview', times: 2, isSilent: true }];
    expect(await reasonOf(await ask(filesOf(folder.id)))).toEqual([503, 'backendError']);
  });

  it('come even if one of them cannot be fetched', async () => {
    const folder = google.add({ name: 'Köy', mimeType: FOLDER, isPublic: true });
    const [first, second] = ['1.mp4', '2.mp4'].map((name) => film({ name, parent: folder.id, isPublic: undefined }));
    google.faults = [{ path: `/download?id=${first!.id}`, times: 1, status: 404 }];
    const { files } = (await (await ask(filesOf(folder.id))).json()) as { files: DriveFile[] };
    expect(files.map(({ id, size, capabilities }) => [id, size, capabilities])).toEqual([
      [first!.id, undefined, { canDownload: false }],
      [second!.id, '500', { canDownload: true }],
    ]);
  });
});

describe('the contents of a file', () => {
  const ranges = () => google.requests.map(({ method, path, headers }) => `${method} ${path} ${headers.range}`);

  it('are passed on in parts', async () => {
    const content = randomBytes(DRIVE_PART + 1000);
    const { id } = film({ content });
    const first = await partOf(id, { from: 0, until: DRIVE_PART, size: content.length });
    expect([first.status, first.headers.get('cache-control')]).toEqual([200, 'no-store']);
    expect((await contentsOf(first)).equals(content.subarray(0, DRIVE_PART))).toBe(true);
    const rest = await contentsOf(await partOf(id, { from: DRIVE_PART, until: content.length, size: content.length }));
    expect(rest.equals(content.subarray(DRIVE_PART))).toBe(true);
    expect(ranges()).toEqual([`GET /download bytes=0-${DRIVE_PART - 1}`, `GET /download bytes=${DRIVE_PART}-${content.length - 1}`]);
  });

  it('are asked for with a key where there is one', async () => {
    process.env.GOOGLE_API_KEY = 'test-key';
    const { id, content } = film({ resourceKey: '0-abc' });
    const headers = { 'x-goog-drive-resource-keys': `${id}/0-abc` };
    expect((await contentsOf(await partOf(id, { from: 100, until: 300, size: 500 }, { headers }))).equals(content!.subarray(100, 300))).toBe(true);
    expect(google.requests).toMatchObject([{ method: 'GET', path: `/drive/v3/files/${id}`, query: { alt: 'media' }, headers: { 'x-goog-api-key': 'test-key', range: 'bytes=100-299', ...headers } }]);
    expect(await reasonOf(await partOf(id, { from: 100, until: 300, size: 500 }))).toEqual([404, 'notFound']);
  });

  it('cannot be asked for in parts that the site could not send', async () => {
    const { id } = film();
    const size = 3 * DRIVE_PART;
    const wrong = [{}, { from: 0, until: DRIVE_PART + 1, size }, { from: 5, until: 5, size }, { from: -1, until: 5, size }, { from: size - 5, until: size + 5, size }, { from: Number.NaN, until: 5, size }];
    for (const numbers of wrong) expect(await reasonOf(await partOf(id, numbers as Record<string, number>))).toEqual([400, 'bad_part']);
    expect(google.requests).toEqual([]);
  });

  it('are never mixed with those of another file', async () => {
    const { id } = film();
    for (const size of [499, 501, 800]) expect(await reasonOf(await partOf(id, { from: 0, until: 400, size }))).toEqual([409, 'drive_file_changed']);
    expect(await reasonOf(await partOf(id, { from: 600, until: 700, size: 800 }))).toEqual([409, 'drive_file_changed']);
  });

  it('do not come without the reason', async () => {
    const answers = [
      [{ status: 302, location: 'https://www.google.com/sorry/index?continue=x' }, 429, 'rateLimitExceeded'],
      [{ status: 500 }, 500, 'backendError'],
      [{ reason: 'page' }, 403, 'downloadQuotaExceeded'],
      [{ status: 404 }, 404, 'notFound'],
    ] as const;
    const { id } = film();
    for (const [fault, ...expected] of answers) {
      google.faults = [{ path: `id=${id}`, times: 2, ...fault }];
      expect(await reasonOf(await partOf(id, { from: 0, until: 500, size: 500, total: 500 }))).toEqual(expected);
    }
    // What did not come is not counted.
    expect((await stateNow()).spent).toBe(0);
  });

  it('are paid from the budget of the month, which leaves something for the film', async () => {
    const { id } = film();
    const transfer = (total: number) => partOf(id, { from: 0, until: 500, size: 500, total });
    const GB = 1e9;
    expect((await stateNow()).traffic / GB).toBeCloseTo(9, 2);
    expect((await transfer(6 * GB)).status).toBe(200);
    // Only the first part of a file says how much there will be.
    await partOf(id, { from: 0, until: 500, size: 500 });
    const { spent, traffic } = await stateNow();
    expect([spent, traffic / GB]).toEqual([expect.closeTo(0.7, 3), expect.closeTo(3, 2)]);

    google.requests.length = 0;
    const refused = await transfer(4 * GB);
    expect([refused.status, await refused.json()]).toMatchObject([402, { error: { code: 'budget', message: expect.stringMatching(/Drive için 2,8 GB kaldı, bu dosya 3,7 GB.*“Dosya seç”/) } }]);
    expect(google.requests).toEqual([]);
    expect((await transfer(traffic)).status).toBe(200);
    expect(await stateNow()).toMatchObject({ traffic: 0, problem: null });
    expect((await ((await transfer(1)).json() as Promise<{ error: { message: string } }>)).error.message).toContain('Drive için yer kalmadı');
  });

  it('are counted apart for somebody who pays Claude with a key of their own', async () => {
    const own = vi.spyOn(settings, 'isThroughNetlify', 'get').mockReturnValue(false);
    const { id } = film();
    await partOf(id, { from: 0, until: 500, size: 500, total: 3e9 });
    const { spent, limit, traffic } = await stateNow();
    expect([spent, limit, traffic / 1e9]).toEqual([0, null, expect.closeTo(7.29, 2)]);
    own.mockRestore();
  });
});
