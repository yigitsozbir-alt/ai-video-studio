import type { AssetKind } from '../../core/asset.ts';
import {
  findDriveLinks,
  type DriveItem,
  type DriveListing,
  type DriveReference,
  type DriveSection,
  type LinkResult,
} from '../../core/drive.ts';
import { formatBytes } from '../../core/size.ts';
import { config } from '../config.ts';
import { HttpError } from '../errors.ts';
import { driveGet, type DriveCredential } from './api.ts';

/** Finds files in Drive: behind shared links and in a connected account. */

export const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';

const FILE_FIELDS =
  'id,name,mimeType,size,resourceKey,modifiedTime,trashed,driveId,thumbnailLink,sha256Checksum,md5Checksum,' +
  'capabilities(canDownload,canListChildren),videoMediaMetadata(durationMillis),' +
  'shortcutDetails(targetId,targetMimeType,targetResourceKey)';

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  /** Drive sends 64-bit numbers as text. */
  size?: string;
  resourceKey?: string;
  modifiedTime?: string;
  trashed?: boolean;
  driveId?: string;
  thumbnailLink?: string;
  sha256Checksum?: string;
  md5Checksum?: string;
  capabilities?: { canDownload?: boolean; canListChildren?: boolean };
  videoMediaMetadata?: { durationMillis?: string };
  shortcutDetails?: { targetId?: string; targetMimeType?: string; targetResourceKey?: string };
}

/** Most files one link or folder may bring in. */
export const MAX_FILES = 300;
const MAX_FOLDERS = 200;
const MAX_LINKS = 20;

const EXTENSIONS: Record<AssetKind, RegExp> = {
  video: /\.(mp4|m4v|mov|mkv|webm|avi|mts|m2ts|ts|mpg|mpeg|3gp|wmv|flv|mxf|gif)$/i,
  audio: /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma|aif|aiff)$/i,
  image: /\.(jpe?g|png|webp|heic|heif|avif|tiff?)$/i,
};

/** What a file can be used as. Null for documents and everything else. */
export function mediaKind({ mimeType, name }: Pick<DriveFile, 'mimeType' | 'name'>): AssetKind | null {
  if (mimeType === 'image/gif' || mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (/^image\/(jpeg|png|webp|hei[cf]|avif|tiff)$/.test(mimeType)) return 'image';
  // Some programs upload camera files without a proper type.
  if (mimeType !== 'application/octet-stream') return null;
  return (Object.keys(EXTENSIONS) as AssetKind[]).find((kind) => EXTENSIONS[kind].test(name)) ?? null;
}

export const isFolder = (file: Pick<DriveFile, 'mimeType'>): boolean => file.mimeType === FOLDER;

/** Why a file cannot be brought in, or null. */
export function importProblem(file: DriveFile): string | null {
  if (file.trashed) return 'Çöp kutusunda';
  if (file.capabilities?.canDownload === false) return 'Sahibi indirmeyi kapatmış';
  if (file.size === undefined) return null;
  if (Number(file.size) === 0) return 'Dosya boş';
  if (Number(file.size) > config.maxUploadBytes) return `Çok büyük, sınır ${formatBytes(config.maxUploadBytes)}`;
  return null;
}

function toItem(file: DriveFile, credential: DriveCredential, folder: string): DriveItem | null {
  const target = file.shortcutDetails;
  const mimeType = target?.targetMimeType ?? file.mimeType;
  const kind = mimeType === FOLDER ? 'folder' : mediaKind({ mimeType, name: file.name });
  const milliseconds = Number(file.videoMediaMetadata?.durationMillis);
  return (
    kind && {
      id: target?.targetId ?? file.id,
      resourceKey: (target ? target.targetResourceKey : file.resourceKey) ?? null,
      access: credential.access,
      kind,
      name: file.name,
      folder,
      size: file.size === undefined ? null : Number(file.size),
      duration: milliseconds > 0 ? milliseconds / 1000 : null,
      modifiedAt: file.modifiedTime ?? null,
      thumbnailUrl: file.thumbnailLink
        ? `/api/google/thumbnail?${new URLSearchParams({ access: credential.access, src: file.thumbnailLink })}`
        : null,
      // Folders are not downloaded themselves, and what a shortcut points at is checked on import.
      problem: kind === 'folder' || target ? null : importProblem(file),
    }
  );
}

/** Reads one item, following a shortcut to what it points at. */
export async function getFile(
  credential: DriveCredential,
  reference: DriveReference,
  signal?: AbortSignal,
): Promise<DriveFile> {
  const read = async (item: DriveReference) => {
    const response = await driveGet(credential, `files/${item.id}`, {
      query: { fields: FILE_FIELDS, supportsAllDrives: 'true' },
      resourceKeys: [item],
      signal,
    });
    return (await response.json()) as DriveFile;
  };
  const file = await read(reference);
  const target = file.shortcutDetails?.targetId;
  if (file.mimeType !== SHORTCUT || !target) return file;
  return read({ id: target, resourceKey: file.shortcutDetails?.targetResourceKey ?? null });
}

/** Reads a file that is about to be transferred. */
export async function getMedia(credential: DriveCredential, reference: DriveReference, signal: AbortSignal): Promise<{ file: DriveFile; size: number }> {
  const file = await getFile(credential, reference, signal);
  const problem = file.size === undefined ? 'İndirilebilir bir dosya değil' : importProblem(file);
  if (problem !== null) throw new HttpError(422, 'drive_file_unusable', `Drive’dan alınamadı: ${problem.toLocaleLowerCase('tr')}.`);
  return { file, size: Number(file.size) };
}

interface ListQuery {
  q: string;
  orderBy: string;
  pageSize: number;
  pageToken?: string;
  driveId?: string;
  parent?: DriveReference;
}

async function listFiles(
  credential: DriveCredential,
  { q, orderBy, pageSize, pageToken, driveId, parent }: ListQuery,
): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
  const response = await driveGet(credential, 'files', {
    query: {
      q,
      orderBy,
      pageSize: String(pageSize),
      pageToken,
      // A shared drive is only searched completely when it is named.
      ...(driveId && credential.access === 'account' && { corpora: 'drive', driveId }),
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    },
    resourceKeys: parent && [parent],
  });
  return (await response.json()) as { files: DriveFile[]; nextPageToken?: string };
}

export interface FoundFile {
  file: DriveFile;
  folder: string;
}

/** Collects the media in a folder and everything below it. */
export async function readFolder(
  credential: DriveCredential,
  root: DriveFile,
): Promise<{ files: FoundFile[]; isTruncated: boolean }> {
  const files: FoundFile[] = [];
  const waiting = [{ id: root.id, resourceKey: root.resourceKey ?? null, driveId: root.driveId, folder: '' }];
  const seen = new Set([root.id]);
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    let pageToken: string | undefined;
    do {
      const page = await listFiles(credential, {
        q: `'${next.id}' in parents and trashed = false`,
        orderBy: 'name_natural',
        pageSize: 1000,
        pageToken,
        driveId: next.driveId,
        parent: next,
      });
      for (const entry of page.files) {
        const mimeType = entry.shortcutDetails?.targetMimeType ?? entry.mimeType;
        const id = entry.shortcutDetails?.targetId ?? entry.id;
        if (seen.has(id)) continue;
        if (mimeType === FOLDER) {
          seen.add(id);
          const resourceKey = (entry.shortcutDetails ? entry.shortcutDetails.targetResourceKey : entry.resourceKey) ?? null;
          const folder = next.folder ? `${next.folder} / ${entry.name}` : entry.name;
          waiting.push({ id, resourceKey, driveId: entry.driveId, folder });
        } else if (mediaKind({ mimeType, name: entry.name })) {
          seen.add(id);
          if (files.length === MAX_FILES) return { files, isTruncated: true };
          files.push({ file: entry, folder: next.folder });
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    if (seen.size > MAX_FILES + MAX_FOLDERS) return { files, isTruncated: true };
  }
  return { files, isTruncated: false };
}

/** Opens a shared item with the first credential that may read it. */
async function openShared(
  credentials: DriveCredential[],
  reference: DriveReference,
): Promise<{ credential: DriveCredential; file: DriveFile }> {
  let refusal: unknown = new HttpError(
    501,
    'google_not_configured',
    'Drive bağlantılarını okumak için sunucuda GOOGLE_API_KEY tanımlanmalı veya bir Google hesabı bağlanmalı.',
    { detail: null },
  );
  for (const [index, credential] of credentials.entries()) {
    try {
      return { credential, file: await getFile(credential, reference) };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      // The first answer describes the link itself, which is what the person pasted.
      if (index === 0) refusal = error;
    }
  }
  throw refusal;
}

/** Lists the media behind every link in the text. */
export async function readLinks(text: string, credentials: DriveCredential[]): Promise<LinkResult> {
  const links = findDriveLinks(text);
  if (links.length === 0) {
    throw new HttpError(
      400,
      'no_drive_link',
      'Google Drive bağlantısı bulunamadı. Dosyanın veya klasörün paylaşım bağlantısını yapıştırın.',
    );
  }
  if (links.length > MAX_LINKS) {
    throw new HttpError(400, 'too_many_links', `Bir seferde en fazla ${MAX_LINKS} bağlantı okunabilir.`);
  }
  const result: LinkResult = { items: [], failures: [], isTruncated: false };
  const seen = new Set<string>();
  for (const { link, reference } of links) {
    const fail = (message: string, detail: string | null = null) => result.failures.push({ link, message, detail });
    if (!reference) {
      fail('Bu bir Google Drive dosya veya klasör bağlantısı değil.');
      continue;
    }
    try {
      const { credential, file } = await openShared(credentials, reference);
      if (!isFolder(file) && !mediaKind(file)) {
        fail('Bu dosya video, ses veya fotoğraf değil.');
        continue;
      }
      const found = isFolder(file)
        ? await readFolder(credential, file)
        : { files: [{ file, folder: '' }], isTruncated: false };
      if (found.files.length === 0) fail('Bu klasörde kullanılabilecek video, ses veya fotoğraf yok.');
      if (found.isTruncated) result.isTruncated = true;
      for (const { file: media, folder } of found.files) {
        const item = toItem(media, credential, folder);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        result.items.push(item);
      }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      // With a single link the whole request failed, so its error says it best.
      if (links.length === 1) throw error;
      fail(error.message, typeof error.details.detail === 'string' ? error.details.detail : null);
    }
  }
  return result;
}

const MEDIA_QUERY = [
  `mimeType = '${FOLDER}'`,
  `mimeType = '${SHORTCUT}'`,
  `mimeType = 'application/octet-stream'`,
  ...['video/', 'audio/', 'image/'].map((prefix) => `mimeType contains '${prefix}'`),
].join(' or ');

interface BrowseRequest {
  section: DriveSection;
  folder: DriveReference | null;
  search: string;
  page: string | null;
}

/** One page of a folder or section of the connected account. */
export async function browse(
  credential: DriveCredential,
  { section, folder, search, page }: BrowseRequest,
): Promise<DriveListing> {
  if (section === 'drives' && !folder && !search) return listSharedDrives(credential, page);
  const parent = folder ?? (section === 'mine' ? { id: 'root', resourceKey: null } : null);
  const conditions = ['trashed = false'];
  let orderBy = 'folder,name_natural';
  if (search) {
    conditions.push(`name contains '${search.replace(/[\\']/g, '\\$&')}'`, `(${MEDIA_QUERY})`);
  } else if (parent) {
    conditions.push(`'${parent.id}' in parents`, `(${MEDIA_QUERY})`);
  } else if (section === 'shared') {
    conditions.push('sharedWithMe = true', `(${MEDIA_QUERY})`);
    orderBy = 'folder,sharedWithMeTime desc';
  } else {
    conditions.push(`mimeType contains 'video/'`);
    orderBy = 'modifiedTime desc';
  }
  const driveId = parent && parent.id !== 'root' ? (await getFile(credential, parent)).driveId : undefined;
  const { files, nextPageToken } = await listFiles(credential, {
    q: conditions.join(' and '),
    orderBy,
    pageSize: 60,
    pageToken: page ?? undefined,
    driveId,
    parent: parent ?? undefined,
  });
  return {
    items: files.map((file) => toItem(file, credential, '')).filter((item) => item !== null),
    nextPage: nextPageToken ?? null,
  };
}

async function listSharedDrives(credential: DriveCredential, page: string | null): Promise<DriveListing> {
  const response = await driveGet(credential, 'drives', {
    query: { pageSize: '100', pageToken: page ?? undefined, fields: 'nextPageToken,drives(id,name)' },
  });
  const { drives, nextPageToken } = (await response.json()) as {
    drives: Array<{ id: string; name: string }>;
    nextPageToken?: string;
  };
  return {
    items: drives.map(({ id, name }) => ({
      id,
      resourceKey: null,
      access: credential.access,
      kind: 'folder',
      name,
      folder: '',
      size: null,
      duration: null,
      modifiedAt: null,
      thumbnailUrl: null,
      problem: null,
    })),
    nextPage: nextPageToken ?? null,
  };
}

/** Thumbnails of private files need the account's token, so the browser cannot load them itself. */
export async function fetchThumbnail(credential: DriveCredential | null, source: string): Promise<Response> {
  const url = URL.canParse(source) ? new URL(source) : null;
  if (!url || !/^https:\/\/lh[3-7]\.googleusercontent\.com$/.test(url.origin)) {
    throw new HttpError(400, 'invalid_thumbnail', 'Küçük resim adresi geçersiz.');
  }
  const headers = credential?.access === 'account' ? await credential.headers() : {};
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  const type = response?.headers.get('content-type') ?? '';
  if (!response?.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) {
    await response?.body?.cancel();
    throw new HttpError(404, 'thumbnail_not_found', 'Küçük resim bulunamadı.');
  }
  return new Response(response.body, {
    headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
  });
}
