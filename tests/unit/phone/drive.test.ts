import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveReference } from '../../../src/core/drive.ts';
import { disk, mountDisk, toBytes } from '../../../src/phone/disk/disk.ts';
import { PageDisk } from '../../../src/phone/disk/page-disk.ts';
import { linkCredential } from '../../../src/phone/instead/server/google/api.ts';
import { transferDriveFile } from '../../../src/phone/instead/server/google/download.ts';
import { enter, useVisit } from '../../../src/phone/site/visit.ts';
import { readLinks } from '../../../src/server/google/drive.ts';
import { stores } from '../../../src/site/stores.ts';
import { FakeGoogle, FOLDER, type FakeFile } from '../../support/google.ts';
import { CODE, Site } from '../../support/site.ts';
import { TestStore } from '../../support/store.ts';

/** Shared files on their way to the phone. What the page and its site do is real, and only Google is not. */

const MIB = 1024 * 1024;
const TARGET = '/data/projects/p/media/a/original';

let google: FakeGoogle;
let site: Site;
let store: TestStore;

beforeEach(async () => {
  google = new FakeGoogle();
  const settings = await google.start();
  // Nobody needs a key for what is shared with everybody.
  site = await Site.start({ ...settings, GOOGLE_API_KEY: '' });
  process.env.GOOGLE_API_URL = `${site.url}claude`;
  const usual = fetch;
  let cookie = '';
  vi.stubGlobal('fetch', async (input: URL, init: RequestInit = {}) => {
    if (!String(input).startsWith(site.url)) return usual(input, init);
    const response = await usual(input, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return response;
  });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { baseURI: site.url, visibilityState: 'visible' }));
  store = new TestStore();
  await openPage();
  await disk().makeFolder(TARGET.slice(0, TARGET.lastIndexOf('/')), true);
  await enter(CODE);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await site.stop();
  await google.stop();
});

const openPage = async () => mountDisk(await PageDisk.open(store));

const video = (more: Partial<FakeFile> = {}) => google.add({ name: 'Otobüs.MOV', mimeType: 'video/quicktime', content: randomBytes(20 * MIB), isPublic: true, ...more });

function bring({ id, resourceKey = null }: { id: string; resourceKey?: string | null }, { signal = new AbortController().signal, onProgress = () => {} }: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {}) {
  return transferDriveFile(linkCredential()!, { id, resourceKey } satisfies DriveReference, TARGET, { signal, onProgress });
}

const failureOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const digestOnPhone = async () => digest(await toBytes(await disk().read(TARGET)));
const around = async () => (await disk().list('/data/projects/p/media/a')).map(({ name }) => name);
/** The parts of files that Google was asked for, as the first and the last byte. */
const parts = () =>
  google.requests
    .filter(({ method, path }) => method === 'GET' && path === '/download')
    .map(({ headers }) => headers.range!.slice('bytes='.length).split('-').map(Number) as [number, number]);
const ALL = [0, 5, 10, 15].map((from) => [from * MIB, (from + 5) * MIB - 1]);
const sorted = (ranges: Array<[number, number]>) => ranges.toSorted(([a], [b]) => a - b);

describe('a shared file on its way to the phone', () => {
  it('comes through the site, in parts that it can send', async () => {
    const file = video();
    const fractions: number[] = [];
    expect(await bring(file, { onProgress: (fraction) => fractions.push(fraction) })).toEqual({ size: 20 * MIB });
    expect(await digestOnPhone()).toBe(digest(file.content!));
    expect(parts()[0]).toEqual(ALL[0]);
    expect(sorted(parts())).toEqual(ALL);
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.toSorted((a, b) => a - b)).toEqual(fractions);
    // It is paid for once, and nothing is left of the parts.
    expect((await stores.spending().list()).blobs).toMatchObject([{ key: expect.stringMatching(/^\d+-2447-traffic$/) }]);
    expect(await around()).toEqual(['original']);
    await openPage();
    expect(await digestOnPhone()).toBe(digest(file.content!));
  });

  it('goes on where the connection broke', async () => {
    const file = video();
    google.faults = [{ dropAfter: 3 * MIB }, { isSilent: true }, { dropAfter: MIB }].map((fault) => ({ path: '/download', method: 'GET', times: 1, ...fault }));
    expect(await bring(file)).toEqual({ size: 20 * MIB });
    expect(await digestOnPhone()).toBe(digest(file.content!));
    // Everything that has arrived is kept, also what was less than a whole part.
    const first = parts().filter(([, last]) => last === 5 * MIB - 1).map(([from]) => from / MIB);
    expect(first).toEqual([0, expect.closeTo(3, 0), expect.closeTo(3, 0), expect.closeTo(4, 0)]);
    expect(first.every((from, index) => index === 0 || from > 2)).toBe(true);
    expect((await stores.spending().list()).blobs).toHaveLength(1);
  });

  it('goes on where the page was closed, unless there is another file by now', async () => {
    const file = video();
    const closed = new AbortController();
    const first = failureOf(bring(file, { signal: closed.signal, onProgress: (fraction) => fraction > 0.5 && closed.abort() }));
    expect(await first).toMatchObject({ name: 'AbortError' });
    await openPage();
    google.requests.length = 0;
    await bring(file);
    expect(parts().every(([from]) => from >= 5 * MIB)).toBe(true);
    expect(await digestOnPhone()).toBe(digest(file.content!));

    const again = new AbortController();
    await failureOf(bring(file, { signal: again.signal, onProgress: (fraction) => fraction > 0.5 && again.abort() }));
    google.files.set(file.id, { ...file, content: randomBytes(9 * MIB), modifiedTime: '2026-12-24T18:00:00.000Z' });
    google.requests.length = 0;
    expect(await bring(file)).toEqual({ size: 9 * MIB });
    expect(parts()).toEqual([[0, 5 * MIB - 1], [5 * MIB, 9 * MIB - 1]]);
    expect(await digestOnPhone()).toBe(digest(google.files.get(file.id)!.content!));
    expect(await around()).toEqual(['original']);
  });

  it('is not put together from two files', async () => {
    const file = video();
    const replace = () => google.files.set(file.id, { ...file, content: randomBytes(18 * MIB) });
    expect(await failureOf(bring(file, { onProgress: replace }))).toMatchObject({ code: 'drive_file_changed' });
    expect(await around()).not.toContain('original');
  });

  it('does not stay in memory when the phone is full', async () => {
    const file = video();
    store.fails = () => store.blobs.size > 0;
    expect(await failureOf(bring(file))).toMatchObject({ status: 507, code: 'disk_full' });
    // What is there already is kept for the next time.
    store.fails = () => false;
    google.requests.length = 0;
    await bring(file);
    expect(sorted(parts())).toEqual(ALL.slice(1));
    expect(await digestOnPhone()).toBe(digest(file.content!));
  });

  it('tells why it does not come', async () => {
    const gone = video({ isPublic: false });
    expect(await failureOf(bring(gone))).toMatchObject({ code: 'drive_not_shared', message: expect.stringContaining('Bağlantıya sahip olan herkes') });
    const locked = video({ canDownload: false });
    expect(await failureOf(bring(locked))).toMatchObject({ code: 'drive_download_quota' });

    // Google may give it at first, and then no more.
    const file = video();
    google.faults = [{ path: '/download', method: 'GET', times: 10, reason: 'page' }];
    expect(await failureOf(bring(file))).toMatchObject({ code: 'drive_download_quota' });
    google.faults = [];
    vi.stubEnv('AI_MONTHLY_DOLLARS', '0.15');
    google.requests.length = 0;
    expect(await failureOf(bring(file))).toMatchObject({ status: 402, code: 'budget', message: expect.stringContaining('yer kalmadı') });
    expect(parts()).toEqual([]);
    vi.unstubAllEnvs();
    expect(await around()).not.toContain('original');
  });

  it('asks for the code again when the site has another one', async () => {
    const file = video();
    process.env.APP_CODE = 'another-code';
    expect(await failureOf(bring(file))).toMatchObject({ status: 401, code: 'locked' });
    expect(useVisit.getState().visit).toEqual({ state: 'locked' });
  });
});

describe('what is behind a link', () => {
  const linkTo = ({ id, mimeType }: FakeFile) => (mimeType === FOLDER ? `https://drive.google.com/drive/folders/${id}?usp=sharing` : `https://drive.google.com/file/d/${id}/view?usp=drive_link`);
  const read = (...files: FakeFile[]) => readLinks(files.map(linkTo).join('\n'), [linkCredential()!]);
  const small = randomBytes(300);

  it('is found in the folder and those inside of it', async () => {
    const folder = google.add({ name: 'Gezi & <Deniz>', mimeType: FOLDER, isPublic: true });
    const inside = google.add({ name: 'Drone’dan', mimeType: FOLDER, parent: folder.id });
    google.add({ name: 'IMG_10.MOV', mimeType: 'video/quicktime', parent: folder.id, content: small });
    google.add({ name: 'IMG_9.MOV', mimeType: 'video/quicktime', parent: folder.id, content: small });
    google.add({ name: 'Şarkı "son" & hali.mp3', mimeType: 'audio/mpeg', parent: folder.id, content: small });
    google.add({ name: 'Kahvaltı.HEIC', mimeType: 'image/heif', parent: folder.id, content: small });
    google.add({ name: 'plan.pdf', mimeType: 'application/pdf', parent: folder.id, content: small });
    google.add({ name: 'video.mp4', mimeType: 'application/vnd.google-apps.document', parent: folder.id });
    google.add({ name: 'yüksekten.mp4', mimeType: 'application/octet-stream', parent: inside.id, content: small });
    google.add({ name: 'kapalı.mp4', mimeType: 'video/mp4', parent: inside.id, content: small, canDownload: false });

    const { items, failures, isTruncated } = await read(folder);
    expect([failures, isTruncated]).toEqual([[], false]);
    expect(items.map(({ name, kind, folder: place, size, problem }) => [name, kind, place, size, problem])).toEqual([
      ['IMG_9.MOV', 'video', '', 300, null],
      ['IMG_10.MOV', 'video', '', 300, null],
      ['Kahvaltı.HEIC', 'image', '', 300, null],
      ['Şarkı "son" & hali.mp3', 'audio', '', 300, null],
      ['kapalı.mp4', 'video', 'Drone’dan', null, null],
      ['yüksekten.mp4', 'video', 'Drone’dan', 300, null],
    ]);
    // Nothing was fetched for that, and nothing but reading was tried.
    expect(parts()).toEqual([]);
    expect(new Set(google.requests.map(({ method }) => method))).toEqual(new Set(['GET', 'HEAD']));
  });

  it('is found completely, however much it is', async () => {
    const folder = google.add({ name: 'Düğün', mimeType: FOLDER, isPublic: true });
    for (let index = 1; index <= 230; index += 1) google.add({ name: `IMG_${index}.MOV`, mimeType: 'video/quicktime', parent: folder.id, content: small });
    const { items } = await read(folder);
    expect(items.map(({ name }) => name)).toEqual(Array.from({ length: 230 }, (_, index) => `IMG_${index + 1}.MOV`));
  });

  it('is recognised without an ending as well', async () => {
    const mp4 = Buffer.concat([Buffer.from('0000001866747970', 'hex'), small]);
    const files = [
      google.add({ name: 'Balkon', mimeType: 'video/mp4', isPublic: true, content: mp4 }),
      google.add({ name: 'Poz', mimeType: 'image/jpeg', isPublic: true, content: Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), small]) }),
      google.add({ name: 'Notlar', mimeType: 'text/plain', isPublic: true, content: Buffer.from('Alınacaklar: ekmek, süt') }),
    ];
    const { items, failures } = await read(...files);
    expect(items.map(({ name, kind }) => [name, kind])).toEqual([['Balkon', 'video'], ['Poz', 'image']]);
    expect(failures.map(({ message }) => message)).toEqual(['Bu dosya video, ses veya fotoğraf değil.']);
  });

  it('says what is wrong with a link', async () => {
    const secret = google.add({ name: 'Özel', mimeType: FOLDER });
    expect(await failureOf(read(secret))).toMatchObject({ code: 'drive_not_shared' });
    const old = video({ resourceKey: '0-aBcD_12' });
    expect(await failureOf(read(old))).toMatchObject({ code: 'drive_not_shared' });
    const { items } = await readLinks(`${linkTo(old)}&resourcekey=0-aBcD_12`, [linkCredential()!]);
    expect(items).toMatchObject([{ name: 'Otobüs.MOV', resourceKey: '0-aBcD_12', size: 20 * MIB }]);

    google.faults = [{ path: '/embeddedfolderview', times: 99, status: 429 }];
    const folder = google.add({ name: 'Yoğun', mimeType: FOLDER, isPublic: true });
    expect(await failureOf(read(folder))).toMatchObject({ code: 'google_rate_limit' });
    google.faults = [{ path: '/embeddedfolderview', times: 99, status: 503 }];
    expect(await failureOf(read(folder))).toMatchObject({ code: 'google_unavailable' });
  });
});
