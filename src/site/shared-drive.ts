import { setTimeout as sleep } from 'node:timers/promises';
import type { AssetKind } from '../core/asset.ts';
import { DRIVE_ID, findDriveLinks, type DriveReference } from '../core/drive.ts';
import { config } from '../server/config.ts';
import { downloadAddress } from '../server/google/api.ts';
import { FOLDER, mediaKind, type DriveFile } from '../server/google/drive.ts';
import { mapLimited } from '../server/parallel.ts';
import { fetchSoon } from './fetch-soon.ts';

/**
 * Finds what everybody with the link may see without a key for the API of
 * Drive: it looks where a browser would look as well. The answers have the form
 * of the API, so nobody else has to know about this.
 */

/** Files in one answer. Google is asked about each of them. */
const PAGE = 100;
const AT_ONCE = 20;
/** Milliseconds for one request to Google. */
const PATIENCE = 10_000;

/** Google says no. Told in the form of the API as well. */
class Refusal extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, reason: string, message: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** `resourceKeys` is the header of the API with the same purpose. With a `range` the file itself comes, otherwise what it is. */
export async function askWithoutKey(address: URL, resourceKeys: string | null, range: string | null = null): Promise<Response> {
  const keys = new Map((resourceKeys ?? '').split(',').map((pair) => pair.split('/') as [string, string | undefined]));
  const named = (id = ''): DriveReference => {
    if (!DRIVE_ID.test(id)) throw notFound(id);
    return { id, resourceKey: keys.get(id) ?? null };
  };
  try {
    const id = /\/files\/([^/]+)$/.exec(address.pathname)?.[1];
    if (id !== undefined && range !== null) return await partOf(named(id), range);
    if (id !== undefined) return Response.json(await itemAt(named(id)));
    const { searchParams } = address;
    const parent = /'([^']+)' in parents/.exec(searchParams.get('q') ?? '')?.[1];
    return Response.json(await filesIn(named(parent), Number(searchParams.get('pageToken') ?? 0)));
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const { status, reason, message } = error;
    return Response.json({ error: { code: status, message, errors: [{ reason, message }] } }, { status });
  }
}

const notFound = (id: string) => new Refusal(404, 'notFound', `File not found: ${id}.`);

async function itemAt(reference: DriveReference): Promise<DriveFile> {
  const { id, resourceKey } = reference;
  const file = await fileAt(reference);
  if (file) return isNamed(file) ? file : { ...file, mimeType: await typeOf(reference) };
  const folder = await folderAt(reference);
  if (!folder) throw notFound(id);
  return { id, name: folder.name, mimeType: FOLDER, ...(resourceKey && { resourceKey }) };
}

async function filesIn(parent: DriveReference, from: number): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
  const folder = await folderAt(parent);
  if (!folder) throw notFound(parent.id);
  const until = from + PAGE;
  const files = await mapLimited(folder.entries.slice(from, until), AT_ONCE, async (entry): Promise<DriveFile> => {
    if (!mediaKind(entry)) return entry;
    try {
      const { size, modifiedTime } = (await fileAt({ id: entry.id, resourceKey: entry.resourceKey ?? null })) ?? {};
      return { ...entry, size, modifiedTime, capabilities: { canDownload: size !== undefined } };
    } catch (error) {
      // Others in the folder may still be fine. What is wrong with this one shows when somebody wants it.
      if (error instanceof Refusal && error.status !== 429) return entry;
      throw error;
    }
  });
  return { files, ...(until < folder.entries.length && { nextPageToken: String(until) }) };
}

/** Tries it once more before it gives up. With a hundred files in a folder, something goes wrong every now and then. */
async function ask(address: URL, init: RequestInit = {}): Promise<Response> {
  return askOnce(address, init).catch(async (error: unknown) => {
    if (error instanceof Refusal && error.status < 500) throw error;
    await sleep(config.googleRetryDelay);
    return askOnce(address, init);
  });
}

async function askOnce(address: URL, init: RequestInit): Promise<Response> {
  // Google sends whoever may not see something to its sign-in.
  const response = await fetchSoon(address, { ...init, redirect: 'manual' }, PATIENCE).catch((error: unknown) => {
    throw new Refusal(503, 'backendError', `${address.host} does not answer: ${String(error)}`);
  });
  const isSuspicious = response.headers.get('location')?.includes('/sorry/');
  if (response.status === 429 || isSuspicious) throw new Refusal(429, 'rateLimitExceeded', `${address.host} has had too many requests.`);
  if (response.status >= 500) throw new Refusal(response.status, 'backendError', `${address.host} answered with ${response.status}.`);
  return response;
}

/** Null when it is no file that everybody may fetch. Then it can still be a folder. */
async function fileAt(reference: DriveReference): Promise<DriveFile | null> {
  const { headers, ok } = await ask(downloadAddress(reference), { method: 'HEAD' });
  if (!ok) return null;
  const name = nameIn(headers.get('content-disposition') ?? '');
  const changed = Date.parse(headers.get('last-modified') ?? '');
  if (name === null) throw tooOften();
  return {
    ...{ id: reference.id, name, mimeType: UNKNOWN, size: headers.get('content-length') ?? '0' },
    ...(reference.resourceKey && { resourceKey: reference.resourceKey }),
    ...(changed && { modifiedTime: new Date(changed).toISOString() }),
  };
}

const tooOften = () => new Refusal(403, 'downloadQuotaExceeded', 'There is a page in the place of the file.');

async function partOf(reference: DriveReference, range: string): Promise<Response> {
  const response = await ask(downloadAddress(reference), { headers: { range } });
  if (!response.ok && response.status !== 416) throw notFound(reference.id);
  if (response.ok && !response.headers.has('content-disposition')) throw tooOften();
  return response;
}

function nameIn(disposition: string): string | null {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  const plain = /filename="((?:[^"\\]|\\.)*)"/.exec(disposition)?.[1];
  // Google sends the letters as they are, and everybody reads headers as if there were none but the Latin ones.
  return plain === undefined ? null : Buffer.from(plain.replace(/\\(.)/g, '$1'), 'latin1').toString('utf8');
}

/** What Google says about files that it does not know, and here about all of them. Then their name tells what they are. */
const UNKNOWN = 'application/octet-stream';
const isNamed = ({ name }: DriveFile) => /\.\w{2,5}$/.test(name);

/** How files begin. In this order, because some videos and photos begin alike. */
const BEGINNINGS: Array<[kind: AssetKind, type: string, beginning: RegExp]> = [
  ['audio', 'audio/mpeg', /^(ID3|\xff[\xf2\xf3\xfb]|OggS|fLaC|RIFF.{4}WAVE|.{4}ftypM4A)/s],
  ['image', 'image/jpeg', /^(\xff\xd8\xff|\x89PNG|RIFF.{4}WEBP|II\*\0|MM\0\*|.{4}ftyp(hei|mif|avi))/s],
  ['video', 'video/mp4', /^(.{4}(ftyp|moov|mdat|wide|free)|\x1aE\xdf\xa3|RIFF.{4}AVI )/s],
];

/** For files that somebody gave a name without an ending. */
async function typeOf(reference: DriveReference): Promise<string> {
  const response = await ask(downloadAddress(reference), { headers: { range: 'bytes=0-31' } });
  const reader = response.body?.getReader();
  const { value } = (await reader?.read()) ?? {};
  // All of the file would come if Google did not care for the range.
  await reader?.cancel();
  const beginning = Buffer.from(value ?? []).subarray(0, 32).toString('latin1');
  return BEGINNINGS.find(([, , pattern]) => pattern.test(beginning))?.[1] ?? UNKNOWN;
}

/** Null when there is no folder that everybody may see. */
async function folderAt({ id, resourceKey }: DriveReference): Promise<{ name: string; entries: DriveFile[] } | null> {
  const address = new URL('/embeddedfolderview', config.googleDriveUrl);
  address.search = new URLSearchParams({ id, ...(resourceKey && { resourcekey: resourceKey }) }).toString();
  const response = await ask(address);
  if (!response.ok) return null;
  const page = await response.text();
  const name = /<title>([^<]*)<\/title>/.exec(page)?.[1];
  const entries = entriesOn(page);
  // An empty folder has a list as well. Without one, Google shows folders in another way than before.
  if (name === undefined || (entries.length === 0 && !page.includes('flip-entries'))) {
    console.warn('There is no list on the page of a folder:', page.slice(0, 2000));
    throw new Refusal(502, 'backendError', 'The page of the folder cannot be read.');
  }
  return { name: textIn(name), entries: entries.sort(byName) };
}

const { compare } = new Intl.Collator('tr', { numeric: true });
const byName = (one: DriveFile, other: DriveFile) => compare(one.name, other.name);

/** Everything in a folder is a link with its name in it. That is the least likely to change. */
const LINKS = /<a\b[^>]*\bhref="([^"]*)"[^>]*>(.*?)<\/a>/gs;

function entriesOn(page: string): DriveFile[] {
  const entries = new Map<string, DriveFile>();
  for (const [, target = '', shown = ''] of page.matchAll(LINKS)) {
    const address = textIn(target);
    const reference = findDriveLinks(address)[0]?.reference;
    const name = textIn(shown.replace(/<[^>]*>/g, ' '));
    // Documents of Google hold no media, whatever they are called.
    if (!reference || name === '' || address.includes('//docs.google.com/')) continue;
    const { id, resourceKey } = reference;
    // The type is only written in the address of the symbol.
    const type = /\/type\/([\w.+-]+\/[\w.+-]+)/.exec(shown)?.[1] ?? UNKNOWN;
    const isFolder = address.includes('/folders/');
    const thumbnail = /<img\b[^>]*\bsrc="(https:\/\/lh\d\.googleusercontent\.com\/[^"]+)"/.exec(shown)?.[1];
    entries.set(id, {
      ...{ id, name, mimeType: isFolder ? FOLDER : mediaKind({ mimeType: type, name }) ? type : UNKNOWN },
      ...(resourceKey && { resourceKey }),
      ...(!isFolder && { thumbnailLink: thumbnail ? textIn(thumbnail) : `https://lh3.googleusercontent.com/d/${id}=w220` }),
    });
  }
  return [...entries.values()];
}

const LETTERS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const textIn = (html: string): string =>
  html
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (all, decimal?: string, hexadecimal?: string, name?: string) => {
      if (name) return LETTERS[name.toLowerCase()] ?? all;
      return String.fromCodePoint(decimal ? Number(decimal) : parseInt(hexadecimal!, 16));
    });
