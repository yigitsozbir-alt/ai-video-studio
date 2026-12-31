import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as callbackRoute from '../../src/app/api/google/callback/route.ts';
import * as connectRoute from '../../src/app/api/google/connect/route.ts';
import * as filesRoute from '../../src/app/api/google/files/route.ts';
import * as linksRoute from '../../src/app/api/google/links/route.ts';
import * as googleRoute from '../../src/app/api/google/route.ts';
import * as thumbnailRoute from '../../src/app/api/google/thumbnail/route.ts';
import * as importsRoute from '../../src/app/api/projects/[projectId]/imports/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import type { Asset } from '../../src/core/asset.ts';
import type { DriveListing, GoogleStatus, ImportResult, LinkResult } from '../../src/core/drive.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { call, createProject, expectFailure, listMedia } from '../support/api.ts';
import { FakeGoogle, FOLDER, SHORTCUT, type FakeFile } from '../support/google.ts';
import { makeVideo, temporaryDirectory, tone } from '../support/media.ts';

let root: string;
let remove: () => Promise<void>;
let video: Buffer;
let google: FakeGoogle;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('drive'));
  video = await readFile(await makeVideo(path.join(root, 'clip.mp4'), { id: 3, frames: 15, sound: tone(440) }));
});
afterAll(() => remove());

beforeEach(async () => {
  google = new FakeGoogle();
  const env = await google.start();
  const dataDir = path.join(root, `data-${randomBytes(4).toString('hex')}`);
  await mkdir(dataDir);
  for (const [name, value] of Object.entries({ ...env, DATA_DIR: dataDir, TOKEN_SECRET: '', APP_URL: '' })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  await preparationIdle();
  // Whatever a test did, Drive itself was only read.
  const drive = google.requests.filter(({ path: address }) => address.startsWith('/drive/'));
  expect(drive.every(({ method }) => method === 'GET')).toBe(true);
  await google.stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const link = (file: FakeFile) =>
  `https://drive.google.com/${file.mimeType === FOLDER ? 'drive/folders' : 'file/d'}/${file.id}?usp=sharing`;
const readLinks = (text: string, cookie = '') =>
  call(linksRoute.POST, 'POST', {}, { body: { text }, headers: { cookie } });
const linksOf = async (response: Response) => {
  expect(response.status).toBe(200);
  return (await response.json()) as LinkResult;
};
const startImport = (projectId: string, items: unknown[], cookie = '') =>
  call(importsRoute.POST, 'POST', { projectId }, { body: { items }, headers: { cookie } });
const importOf = async (response: Response) => {
  expect(response.status).toBe(202);
  return (await response.json()) as ImportResult;
};
const publicItem = (file: FakeFile) => ({ id: file.id, resourceKey: file.resourceKey ?? null, access: 'link' });

/** Goes through sign-in like a browser: to Google, through the consent page and back. */
async function signIn(returnTo = '/'): Promise<{ location: string; cookie: string }> {
  const start = await call(connectRoute.GET, 'GET', {}, { query: `?returnTo=${encodeURIComponent(returnTo)}` });
  const consent = await fetch(start.headers.get('location')!, { redirect: 'manual' });
  return comeBack(consent.headers.get('location')!, start.headers.getSetCookie());
}

async function comeBack(address: string, cookies: string[]): Promise<{ location: string; cookie: string }> {
  const jar = (values: string[]) => values.map((value) => value.split(';')[0]).join('; ');
  const request = new Request(address, { headers: { cookie: jar(cookies), 'sec-fetch-site': 'cross-site' } });
  const response = await callbackRoute.GET(request);
  expect(response.status).toBe(303);
  return { location: response.headers.get('location')!, cookie: jar(response.headers.getSetCookie()) };
}

const statusOf = async (cookie: string) => {
  const response = await call(googleRoute.GET, 'GET', {}, { headers: { cookie } });
  return ((await response.json()) as { google: GoogleStatus }).google;
};

describe('shared links', () => {
  it('list one public video with its details', async () => {
    const file = google.add({
      ...{ name: 'Düğün.mp4', mimeType: 'video/mp4', content: video, isPublic: true, durationMillis: 500 },
    });
    const { items, failures } = await linksOf(await readLinks(`Buyurun: ${link(file)}`));
    expect(failures).toEqual([]);
    expect(items).toMatchObject([
      { id: file.id, name: 'Düğün.mp4', kind: 'video', size: video.length, duration: 0.5, access: 'link', problem: null },
    ]);
    expect(google.requests.every(({ query }) => !('key' in query))).toBe(true);
  });

  it('list every video in a folder, its subfolders and behind shortcuts', async () => {
    google.pageSize = 2;
    const folder = google.add({ name: 'Kapadokya', mimeType: FOLDER, isPublic: true });
    const inside = google.add({ name: 'Balonlar', mimeType: FOLDER, parent: folder.id });
    const outside = google.add({ name: 'asıl.mov', mimeType: 'video/quicktime', content: video, isPublic: true });
    for (const name of ['10.mp4', '2.mp4', '1.mp4']) {
      google.add({ name, mimeType: 'video/mp4', content: video, parent: folder.id });
    }
    google.add({ name: 'kamera.MTS', mimeType: 'application/octet-stream', content: video, parent: inside.id });
    google.add({ name: 'şarkı.mp3', mimeType: 'audio/mpeg', content: video, parent: inside.id });
    google.add({ name: 'notlar', mimeType: 'application/vnd.google-apps.document', parent: folder.id });
    google.add({ name: 'silinen.mp4', mimeType: 'video/mp4', content: video, parent: folder.id, trashed: true });
    google.add({
      ...{ name: 'kısayol.mov', mimeType: SHORTCUT, parent: folder.id },
      target: { id: outside.id, mimeType: outside.mimeType },
    });
    const { items, isTruncated } = await linksOf(await readLinks(link(folder)));
    expect(items.map(({ folder: place, name, kind }) => [place, name, kind])).toEqual([
      ['', '1.mp4', 'video'],
      ['', '2.mp4', 'video'],
      ['', '10.mp4', 'video'],
      ['', 'kısayol.mov', 'video'],
      ['Balonlar', 'kamera.MTS', 'video'],
      ['Balonlar', 'şarkı.mp3', 'audio'],
    ]);
    expect(items[3]!.id).toBe(outside.id);
    expect(items.map(({ problem }) => problem)).toEqual(Array(6).fill(null));
    expect(isTruncated).toBe(false);
  });

  it('say what is wrong with a link', async () => {
    const hidden = google.add({ name: 'gizli.mp4', mimeType: 'video/mp4', content: video });
    const refused = await expectFailure(await readLinks(link(hidden)), 404, 'drive_not_shared');
    expect(refused).toMatchObject({ detail: `Google: File not found: ${hidden.id}.` });

    const note = google.add({ name: 'Liste', mimeType: 'application/vnd.google-apps.spreadsheet', isPublic: true });
    const empty = google.add({ name: 'Boş', mimeType: FOLDER, isPublic: true });
    const fine = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    const text = [link(note), link(empty), link(hidden), 'https://youtu.be/abc', link(fine)].join('\n');
    const { items, failures } = await linksOf(await readLinks(text));
    expect(items.map(({ name }) => name)).toEqual(['a.mp4']);
    expect(failures.map(({ message }) => message)).toEqual([
      'Bu dosya video, ses veya fotoğraf değil.',
      'Bu klasörde kullanılabilecek video, ses veya fotoğraf yok.',
      expect.stringContaining('Bağlantıya sahip olan herkes'),
      'Bu bir Google Drive dosya veya klasör bağlantısı değil.',
    ]);
    await expectFailure(await readLinks('videolarım nerede'), 400, 'no_drive_link');
  });

  it('mark files whose owner does not allow downloading', async () => {
    const folder = google.add({ name: 'Karışık', mimeType: FOLDER, isPublic: true });
    google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, parent: folder.id, canDownload: false });
    google.add({ name: 'b.mp4', mimeType: 'video/mp4', content: Buffer.alloc(0), parent: folder.id });
    google.add({ name: 'c.mp4', mimeType: 'video/mp4', content: video, parent: folder.id });
    vi.stubEnv('MAX_UPLOAD_MB', '1');
    google.add({ name: 'd.mp4', mimeType: 'video/mp4', content: Buffer.alloc(1024 * 1024 + 1), parent: folder.id });
    const { items } = await linksOf(await readLinks(link(folder)));
    expect(items.map(({ problem }) => problem)).toEqual([
      'Sahibi indirmeyi kapatmış',
      'Dosya boş',
      null,
      'Çok büyük, sınır 1 MB',
    ]);
    const project = await createProject();
    const { assets, skipped } = await importOf(await startImport(project.id, [publicItem(folder)]));
    expect(assets.map(({ name }) => name)).toEqual(['c.mp4']);
    expect(skipped).toHaveLength(3);
  });

  it('send the resource key that older links need', async () => {
    const file = google.add({ name: 'eski.mp4', mimeType: 'video/mp4', content: video, isPublic: true, resourceKey: '0-abc' });
    await expectFailure(await readLinks(link(file)), 404, 'drive_not_shared');
    const { items } = await linksOf(await readLinks(`${link(file)}&resourcekey=0-abc`));
    expect(items).toMatchObject([{ resourceKey: '0-abc' }]);
    const project = await createProject();
    await importOf(await startImport(project.id, items));
    await preparationIdle();
    expect(await listMedia(project.id)).toMatchObject([{ status: 'ready' }]);
  });

  it('explain problems with the setup of the server', async () => {
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    vi.stubEnv('GOOGLE_API_KEY', 'yanlış'.normalize('NFKD').replace(/[^\x20-\x7e]/g, ''));
    const invalid = await expectFailure(await readLinks(link(file)), 502, 'google_key_invalid');
    expect(invalid).toMatchObject({ detail: 'Google: API key not valid. Please pass a valid API key.' });
    vi.stubEnv('GOOGLE_API_KEY', '');
    await expectFailure(await readLinks(link(file)), 501, 'google_not_configured');
    vi.stubEnv('GOOGLE_API_KEY', 'test-key');
    google.faults = [{ path: '/drive/v3/files', times: 1, status: 403, reason: 'accessNotConfigured' }];
    await expectFailure(await readLinks(link(file)), 502, 'google_api_disabled');
    google.faults = [{ path: '/drive/v3/files', times: 99, status: 500 }];
    await expectFailure(await readLinks(link(file)), 502, 'google_unavailable');
    google.faults = [{ path: '/drive/v3/files', times: 2, status: 403, reason: 'userRateLimitExceeded' }];
    expect((await linksOf(await readLinks(link(file)))).items).toHaveLength(1);
    await google.stop();
    await expectFailure(await readLinks(link(file)), 502, 'google_unreachable');
  });
});

describe('importing', () => {
  it('brings a folder into the project and prepares every file', async () => {
    const folder = google.add({ name: 'Çekimler', mimeType: FOLDER, isPublic: true });
    for (const name of ['1.mp4', '2.mp4', '3.mp4']) {
      google.add({ name, mimeType: 'video/mp4', content: video, parent: folder.id });
    }
    const project = await createProject();
    const { assets } = await importOf(await startImport(project.id, [publicItem(folder)]));
    expect(assets.map(({ name, status }) => [name, status])).toEqual([
      ['1.mp4', 'importing'],
      ['2.mp4', 'importing'],
      ['3.mp4', 'importing'],
    ]);
    await preparationIdle();
    const media = await listMedia(project.id);
    expect(media.map(({ name, status, media: info }) => [name, status, info?.duration])).toEqual([
      ['1.mp4', 'ready', 0.5],
      ['2.mp4', 'ready', 0.5],
      ['3.mp4', 'ready', 0.5],
    ]);
    // Nothing about the connection is told to the browser.
    expect(JSON.stringify(media)).not.toMatch(/origin|session/);

    // Asking again does not bring the same files twice.
    const again = await importOf(await startImport(project.id, [publicItem(folder)]));
    expect(again.assets).toEqual([]);
    expect(again.skipped.map(({ reason }) => reason)).toEqual(Array(3).fill('Projede zaten var'));
  });

  it('continues where a broken connection stopped', async () => {
    const content = randomBytes(3_000_000);
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content, isPublic: true });
    google.faults = [
      { path: 'alt=media', times: 1, dropAfter: 1_000_000 },
      { path: 'alt=media', times: 2, status: 503 },
      { path: 'alt=media', times: 1, dropAfter: 500_000 },
    ];
    const project = await createProject();
    const { assets } = await importOf(await startImport(project.id, [publicItem(file)]));
    await preparationIdle();
    const stored = path.join(process.env.DATA_DIR!, 'projects', project.id, 'media', assets[0]!.id, 'original');
    expect((await readFile(stored)).equals(content)).toBe(true);
    const starts = google.requests
      .filter(({ query }) => query.alt === 'media')
      .map(({ headers }) => Number(/bytes=(\d+)/.exec(headers.range ?? '')?.[1]));
    expect(starts[0]).toBe(0);
    expect(starts.at(-1)).toBeGreaterThan(0);
    expect(starts).toEqual(starts.toSorted((a, b) => a - b));
  });

  it('resumes after a server restart from the bytes on disk', async () => {
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    const project = await createProject();
    google.faults = [{ path: 'alt=media', times: 99, status: 403, reason: 'cannotDownloadFile' }];
    const { assets } = await importOf(await startImport(project.id, [publicItem(file)]));
    await preparationIdle();
    // As if the server had stopped halfway through.
    const directory = path.join(process.env.DATA_DIR!, 'projects', project.id, 'media', assets[0]!.id);
    const record = JSON.parse(await readFile(path.join(directory, 'asset.json'), 'utf8')) as object;
    await writeFile(path.join(directory, 'asset.json'), JSON.stringify({ ...record, status: 'importing', error: null }));
    await writeFile(path.join(directory, 'original.part'), video.subarray(0, 5000));
    google.faults = [];
    google.requests.length = 0;
    expect(await listMedia(project.id)).toMatchObject([{ status: 'importing' }]);
    await preparationIdle();
    expect(await listMedia(project.id)).toMatchObject([{ status: 'ready' }]);
    expect(google.requests.find(({ query }) => query.alt === 'media')?.headers.range).toMatch(/^bytes=5000-/);
  });

  it('never keeps a file that does not match its checksum', async () => {
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    const project = await createProject();
    google.faults = [{ path: 'alt=media', times: 99, status: 403, reason: 'cannotDownloadFile' }];
    const { assets } = await importOf(await startImport(project.id, [publicItem(file)]));
    await preparationIdle();
    const directory = path.join(process.env.DATA_DIR!, 'projects', project.id, 'media', assets[0]!.id);
    await writeFile(path.join(directory, 'original.part'), Buffer.alloc(5000, 1));
    google.faults = [];
    const retry = await call(assetRoute.POST, 'POST', { projectId: project.id, assetId: assets[0]!.id });
    expect(((await retry.json()) as { asset: Asset }).asset.status).toBe('importing');
    await preparationIdle();
    // The wrong start was noticed, thrown away and fetched again.
    expect(await listMedia(project.id)).toMatchObject([{ status: 'ready' }]);
    expect((await readFile(path.join(directory, 'original'))).equals(video)).toBe(true);
  });

  it('reports why a file could not be transferred', async () => {
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    google.faults = [{ path: 'alt=media', times: 1, status: 403, reason: 'downloadQuotaExceeded' }];
    const project = await createProject();
    await importOf(await startImport(project.id, [publicItem(file)]));
    await preparationIdle();
    expect(await listMedia(project.id)).toMatchObject([{ status: 'failed', error: expect.stringContaining('çok indirildiği') }]);
  });

  it('stops the transfer when the file is removed from the project', async () => {
    const content = randomBytes(200_000);
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content, isPublic: true });
    vi.stubEnv('GOOGLE_RETRY_DELAY', '60000');
    google.faults = [{ path: 'alt=media', times: 99, status: 503 }];
    const project = await createProject();
    const { assets } = await importOf(await startImport(project.id, [publicItem(file)]));
    const response = await call(assetRoute.DELETE, 'DELETE', { projectId: project.id, assetId: assets[0]!.id });
    expect(response.status).toBe(204);
    expect(await listMedia(project.id)).toEqual([]);
  });

  it('brings in what it can when some of the chosen files are unavailable', async () => {
    const fine = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, isPublic: true });
    const hidden = google.add({ name: 'gizli.mp4', mimeType: 'video/mp4', content: video });
    const project = await createProject();
    const { assets, skipped } = await importOf(await startImport(project.id, [hidden, fine].map(publicItem)));
    expect(assets.map(({ name }) => name)).toEqual(['a.mp4']);
    expect(skipped).toEqual([{ id: hidden.id, name: null, reason: expect.stringContaining('erişilemiyor') }]);
  });

  it('checks the request', async () => {
    const project = await createProject();
    await expectFailure(await startImport(project.id, []), 400, 'invalid_request');
    await expectFailure(
      await startImport(project.id, [{ id: '../../../about', resourceKey: null, access: 'link' }]),
      400,
      'invalid_request',
    );
    const item = { id: 'x'.repeat(20), resourceKey: null };
    await expectFailure(await startImport(project.id, [{ ...item, access: 'account' }]), 401, 'google_reconnect');
    await expectFailure(await startImport('a'.repeat(16), [{ ...item, access: 'link' }]), 404, 'project_not_found');
  });
});

describe('a connected Google account', () => {
  it('is connected with read-only access and can be disconnected', async () => {
    const { location, cookie } = await signIn('/projects/abc');
    expect(location).toBe('/google?returnTo=%2Fprojects%2Fabc');
    expect(await statusOf(cookie)).toEqual({
      canReadLinks: true,
      canSignIn: true,
      account: { name: 'Deneme Kişisi', email: 'deneme@example.com' },
    });
    const consent = google.requests.find(({ path: address }) => address === '/o/oauth2/v2/auth')!;
    expect(consent.query.scope).toBe('https://www.googleapis.com/auth/drive.readonly');

    const response = await call(googleRoute.DELETE, 'DELETE', {}, { headers: { cookie } });
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(google.activeRefreshTokens).toBe(0);
    expect((await statusOf(cookie)).account).toBeNull();
    expect(await readdir(path.join(process.env.DATA_DIR!, 'google'))).toEqual([]);
  });

  it('keeps tokens encrypted and out of the browser', async () => {
    const { cookie } = await signIn();
    const directory = path.join(process.env.DATA_DIR!, 'google');
    const [name] = await readdir(directory);
    const stored = await readFile(path.join(directory, name!), 'utf8');
    expect(stored).not.toMatch(/refresh-|access-|deneme@/);
    expect(cookie).not.toMatch(/refresh-|access-/);
    expect(cookie).not.toContain(name!.replace('.json', ''));
    // Windows has other permissions, which come from the folder around them.
    if (process.platform !== 'win32') {
      expect((await stat(directory)).mode & 0o077).toBe(0);
      expect((await stat(path.join(process.env.DATA_DIR!, 'secret.key'))).mode & 0o077).toBe(0);
    }

    // Another key cannot read it, so the account simply counts as not connected.
    vi.stubEnv('TOKEN_SECRET', 'başka bir anahtar');
    expect((await statusOf(cookie)).account).toBeNull();
  });

  it('cannot be used by somebody who has only a copy of the data folder', async () => {
    const { cookie } = await signIn();
    expect((await statusOf(cookie)).account).not.toBeNull();
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'not in the folder');
    expect((await statusOf(cookie)).account).toBeNull();
  });

  it('gets a new key when a power cut left an empty one', async () => {
    const file = path.join(process.env.DATA_DIR!, 'secret.key');
    await writeFile(file, '');
    const { cookie } = await signIn();
    expect((await statusOf(cookie)).account).not.toBeNull();
    expect((await readFile(file)).length).toBe(32);
  });

  it('refuses a sign-in this browser did not start', async () => {
    const start = await call(connectRoute.GET, 'GET', {});
    const consent = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    const address = consent.headers.get('location')!;
    const forged = await comeBack(address, []);
    expect(forged.location).toContain('error=google_state');
    const changed = await comeBack(address.replace(/state=[^&]+/, 'state=other'), start.headers.getSetCookie());
    expect(changed.location).toContain('error=google_state');
    expect((await statusOf(changed.cookie)).account).toBeNull();
    const cookies = start.headers.getSetCookie();
    expect(cookies[0]).toMatch(/HttpOnly; SameSite=Lax/);
  });

  it('explains a refused or incomplete permission', async () => {
    google.consent = { action: 'deny', scope: '' };
    expect((await signIn()).location).toContain('error=google_denied');
    google.consent = { action: 'allow', scope: 'openid' };
    expect((await signIn()).location).toContain('error=google_scope_missing');
    google.consent = { action: 'allow', scope: 'https://www.googleapis.com/auth/drive.readonly' };
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'wrong');
    expect((await signIn()).location).toContain('error=google_client_invalid');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    const start = await call(connectRoute.GET, 'GET', {});
    expect(start.headers.get('location')).toContain('error=google_not_configured');
  });

  it('only returns to pages of this app', async () => {
    for (const address of ['https://evil.example', '//evil.example', '/\\evil.example', '/.//evil.example', 'javascript:alert(1)']) {
      expect((await signIn(address)).location).toBe('/google?');
    }
  });

  it('marks its cookies as secure behind https', async () => {
    vi.stubEnv('APP_URL', 'https://studio.example');
    const start = await call(connectRoute.GET, 'GET', {});
    expect(start.headers.get('set-cookie')).toContain('; Secure');
    expect(new URL(start.headers.get('location')!).searchParams.get('redirect_uri')).toBe(
      'https://studio.example/api/google/callback',
    );
  });

  it('shows folders and videos and imports private ones', async () => {
    const { cookie } = await signIn();
    const folder = google.add({ name: 'Projeler', mimeType: FOLDER });
    const inFolder = google.add({ name: 'gizli.mp4', mimeType: 'video/mp4', content: video, parent: folder.id });
    google.add({ name: 'sunum', mimeType: 'application/vnd.google-apps.presentation' });
    google.add({ name: "Ali'nin \\ videosu.mp4", mimeType: 'video/mp4', content: video, modifiedTime: '2026-12-29T00:00:00Z' });
    google.add({ name: 'paylaşılan.mp4', mimeType: 'video/mp4', content: video, isShared: true, parent: 'elsewhere' });
    google.drives.push({ id: '0ABCdefGHIjkl', name: 'Ekip' });
    const browse = async (query: string) => {
      const response = await call(filesRoute.GET, 'GET', {}, { query, headers: { cookie } });
      expect(response.status).toBe(200);
      const { items } = (await response.json()) as DriveListing;
      expect(items.every(({ problem }) => problem === null)).toBe(true);
      return items.map(({ name, kind }) => `${kind} ${name}`);
    };
    expect(await browse('?section=mine')).toEqual(['folder Projeler', "video Ali'nin \\ videosu.mp4"]);
    expect(await browse(`?section=mine&folder=${folder.id}`)).toEqual(['video gizli.mp4']);
    expect(await browse('?section=shared')).toEqual(['video paylaşılan.mp4']);
    expect(await browse('?section=drives')).toEqual(['folder Ekip']);
    expect((await browse('?section=recent'))[0]).toBe("video Ali'nin \\ videosu.mp4");
    expect(await browse(`?search=${encodeURIComponent("ali'nin \\")}`)).toEqual(["video Ali'nin \\ videosu.mp4"]);

    const project = await createProject();
    const item = { id: folder.id, resourceKey: null, access: 'account' };
    await expectFailure(await startImport(project.id, [{ ...item, access: 'link' }], cookie), 404, 'drive_not_shared');
    const { assets } = await importOf(await startImport(project.id, [item], cookie));
    expect(assets.map(({ name }) => name)).toEqual([inFolder.name]);
    await preparationIdle();
    expect(await listMedia(project.id)).toMatchObject([{ status: 'ready' }]);
  });

  it('opens links that are shared with that account only', async () => {
    const { cookie } = await signIn();
    const file = google.add({ name: 'özel.mp4', mimeType: 'video/mp4', content: video });
    await expectFailure(await readLinks(link(file)), 404, 'drive_not_shared');
    const { items } = await linksOf(await readLinks(link(file), cookie));
    expect(items).toMatchObject([{ name: 'özel.mp4', access: 'account' }]);
  });

  it('gets a new token when the old one expires and notices a withdrawn permission', async () => {
    const { cookie } = await signIn();
    google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video });
    const list = () => call(filesRoute.GET, 'GET', {}, { query: '?section=mine', headers: { cookie } });
    google.expireAccessTokens();
    const both = await Promise.all([list(), list(), list()]);
    expect(both.map(({ status }) => status)).toEqual([200, 200, 200]);
    // Requests at the same time share one new token.
    expect(google.requests.filter(({ body }) => body.grant_type === 'refresh_token')).toHaveLength(1);

    google.revokeAll();
    const failure = await expectFailure(await list(), 401, 'google_reconnect');
    expect(failure).toMatchObject({ detail: 'Google: Token has been expired or revoked.' });
    expect((await statusOf(cookie)).account).toBeNull();
  });

  it('replaces an older connection without ending the new one at Google', async () => {
    const first = await signIn();
    const file = google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video });
    const project = await createProject();
    google.faults = [{ path: 'alt=media', times: 99, status: 403, reason: 'cannotDownloadFile' }];
    const item = { id: file.id, resourceKey: null, access: 'account' };
    const { assets } = await importOf(await startImport(project.id, [item], first.cookie));
    await preparationIdle();
    google.faults = [];

    const start = await call(connectRoute.GET, 'GET', {}, { headers: { cookie: first.cookie } });
    const consent = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    const flow = start.headers.getSetCookie().map((value) => value.split(';')[0]!);
    const second = await comeBack(consent.headers.get('location')!, [...flow, first.cookie.split('; ').at(-1)!]);
    expect(google.requests.some(({ path: address }) => address === '/revoke')).toBe(false);
    expect((await statusOf(first.cookie)).account).toBeNull();
    expect((await statusOf(second.cookie)).account).not.toBeNull();
    expect(await readdir(path.join(process.env.DATA_DIR!, 'google'))).toHaveLength(1);

    // Trying again uses the account that is connected now.
    const params = { projectId: project.id, assetId: assets[0]!.id };
    await call(assetRoute.POST, 'POST', params, { headers: { cookie: second.cookie } });
    await preparationIdle();
    expect(await listMedia(project.id)).toMatchObject([{ status: 'ready' }]);
  });

  it('is not shared with other browsers', async () => {
    await signIn();
    expect((await statusOf('')).account).toBeNull();
    expect((await statusOf('google_session=guess')).account).toBeNull();
    await expectFailure(await call(filesRoute.GET, 'GET', {}), 401, 'google_reconnect');
  });

  it('shows thumbnails of private files without giving away the token', async () => {
    const { cookie } = await signIn();
    const thumbnail = Buffer.from('/9j/4AAQSkZJRg==', 'base64');
    google.add({ name: 'a.mp4', mimeType: 'video/mp4', content: video, thumbnail });
    const listing = await call(filesRoute.GET, 'GET', {}, { query: '?section=mine', headers: { cookie } });
    const [item] = ((await listing.json()) as DriveListing).items;
    const query = item!.thumbnailUrl!.replace('/api/google/thumbnail', '');
    const restore = google.interceptThumbnails();
    try {
      const picture = await call(thumbnailRoute.GET, 'GET', {}, { query, headers: { cookie } });
      expect(Buffer.from(await picture.arrayBuffer())).toEqual(thumbnail);
      const foreign = await call(thumbnailRoute.GET, 'GET', {}, { query });
      await expectFailure(foreign, 404, 'thumbnail_not_found');
    } finally {
      restore();
    }

    const before = google.requests.length;
    for (const src of ['https://evil.example/a.jpg', 'http://169.254.169.254/latest', 'https://script.googleusercontent.com/x']) {
      const response = await call(thumbnailRoute.GET, 'GET', {}, {
        query: `?access=account&src=${encodeURIComponent(src)}`,
        headers: { cookie },
      });
      await expectFailure(response, 400, 'invalid_thumbnail');
    }
    expect(google.requests).toHaveLength(before);
  });
});
