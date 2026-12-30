import { copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Asset, AssetKind, AssetStatus } from '../core/asset.ts';
import type { DriveReference } from '../core/drive.ts';
import { createId } from '../core/ids.ts';
import type { SpeechRange } from '../core/sound.ts';
import { config } from './config.ts';
import { hasErrorCode, HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
import { accountCredential } from './google/account.ts';
import { linkCredential } from './google/api.ts';
import { transferDriveFile } from './google/download.ts';
import { prepareMedia, type PreparedMedia } from './ingest.ts';
import { paths } from './paths.ts';
import { getProject } from './projects.ts';
import { JobQueue } from './queue.ts';
import { singleton } from './singleton.ts';

export interface StoredAsset {
  id: string;
  name: string;
  /** Guessed from the file name until the file has been read. */
  kind: AssetKind;
  status: AssetStatus;
  error: string | null;
  size: number;
  createdAt: string;
  prepared: PreparedMedia | null;
  /** When somebody speaks. Missing until the sound was analysed. */
  speech?: SpeechRange[];
  /** Where the file comes from when it was not uploaded. */
  origin?: DriveOrigin;
}

export interface DriveOrigin extends DriveReference {
  /** Stored account that reads the file. Null when it is shared with everyone. */
  session: string | null;
}

const queue = singleton('media-queue', () => new JobQueue(() => config.mediaConcurrency));
/** Transfers mostly wait for the network, so they do not take a place among the FFmpeg jobs. */
const imports = singleton('import-queue', () => new JobQueue(() => 3));
const progress = singleton('media-progress', () => new Map<string, number>());

const jobKey = (projectId: string, assetId: string) => `${projectId}/${assetId}`;
const assetFile = (projectId: string, assetId: string) => path.join(paths.asset(projectId, assetId), 'asset.json');

/** Files a browser may request, with their type. The original is never served. */
const PUBLIC_FILES: Record<string, string> = {
  'preview.mp4': 'video/mp4',
  'preview.webp': 'image/webp',
  'audio.m4a': 'audio/mp4',
  'cover.jpg': 'image/jpeg',
  'strip.jpg': 'image/jpeg',
  'peaks.bin': 'application/octet-stream',
};

export function publicFile(projectId: string, assetId: string, name: string): { file: string; contentType: string } {
  const contentType = Object.hasOwn(PUBLIC_FILES, name) ? PUBLIC_FILES[name] : undefined;
  if (!contentType) throw new HttpError(404, 'not_found', 'Dosya bulunamadı.');
  return { file: path.join(paths.asset(projectId, assetId), name), contentType };
}

function toAsset(projectId: string, stored: StoredAsset): Asset {
  const url = (name: string) => `/api/projects/${projectId}/media/${stored.id}/${name}`;
  const { prepared } = stored;
  return {
    id: stored.id,
    name: stored.name,
    kind: stored.kind,
    status: stored.status,
    progress: stored.status === 'ready' ? 1 : (progress.get(jobKey(projectId, stored.id)) ?? 0),
    error: stored.error,
    size: stored.size,
    createdAt: stored.createdAt,
    media: prepared?.media ?? null,
    pictureUrl: prepared?.picture ? url(prepared.picture) : null,
    audioUrl: prepared?.hasAudioFile ? url('audio.m4a') : null,
    coverUrl: prepared?.picture ? url('cover.jpg') : null,
    strip: prepared?.strip ? { url: url('strip.jpg'), ...prepared.strip } : null,
    waveform: prepared?.peaksPerSecond ? { url: url('peaks.bin'), peaksPerSecond: prepared.peaksPerSecond } : null,
    speech: stored.speech ?? null,
  };
}

async function readAsset(projectId: string, assetId: string): Promise<StoredAsset> {
  const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
  if (!asset) throw new HttpError(404, 'asset_not_found', 'Medya bulunamadı. Silinmiş olabilir.');
  return asset;
}

export async function listStoredAssets(projectId: string): Promise<StoredAsset[]> {
  const ids = await listDirectory(paths.media(projectId));
  const assets = await Promise.all(ids.map((id) => readJson<StoredAsset>(assetFile(projectId, id))));
  return assets.filter((asset) => asset !== null).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listAssets(projectId: string): Promise<Asset[]> {
  const assets = await listStoredAssets(projectId);
  for (const asset of assets) {
    // Work that a server restart interrupted starts again when it is next needed.
    resume(projectId, asset);
  }
  return assets.map((asset) => toAsset(projectId, asset));
}

function guessKind(name: string): AssetKind {
  const extension = path.extname(name).toLowerCase();
  if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.aif', '.aiff'].includes(extension)) {
    return 'audio';
  }
  return ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.tif', '.tiff'].includes(extension) ? 'image' : 'video';
}

function newAsset(name: string, kind: AssetKind, size: number, status: AssetStatus, time = Date.now()): StoredAsset {
  const createdAt = new Date(time).toISOString();
  return { id: createId(), name, kind, status, error: null, size, createdAt, prepared: null };
}

/** Takes ownership of an uploaded file and starts preparing it. */
export async function addAsset(projectId: string, upload: { file: string; name: string; size: number }): Promise<Asset> {
  await getProject(projectId);
  const asset = newAsset(upload.name, guessKind(upload.name), upload.size, 'processing');
  const directory = paths.asset(projectId, asset.id);
  await mkdir(directory, { recursive: true });
  await rename(upload.file, path.join(directory, 'original'));
  await writeJson(assetFile(projectId, asset.id), asset);
  resume(projectId, asset);
  return toAsset(projectId, asset);
}

/** Adds a Drive file. It is transferred first and then prepared like an upload. `time` keeps files in order. */
export async function addDriveAsset(
  projectId: string,
  { name, kind, size, origin }: { name: string; kind: AssetKind; size: number; origin: DriveOrigin },
  time: number,
): Promise<Asset> {
  const asset: StoredAsset = { ...newAsset(name, kind, size, 'importing', time), origin };
  await mkdir(paths.asset(projectId, asset.id), { recursive: true });
  await writeJson(assetFile(projectId, asset.id), asset);
  resume(projectId, asset);
  return toAsset(projectId, asset);
}

/** Queues the work an asset still needs. Does nothing when it is queued already. */
function resume(projectId: string, asset: StoredAsset): void {
  if (asset.status === 'importing') enqueueImport(projectId, asset.id);
  if (asset.status === 'processing') enqueuePreparation(projectId, asset.id);
}

function enqueueImport(projectId: string, assetId: string): void {
  const key = jobKey(projectId, assetId);
  imports.add(key, async (signal) => {
    const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
    if (asset?.status !== 'importing' || !asset.origin) return;
    let next: StoredAsset;
    try {
      const { origin } = asset;
      const credential = origin.session === null ? linkCredential() : accountCredential(origin.session);
      if (!credential) throw new HttpError(501, 'google_not_configured', 'Sunucuda GOOGLE_API_KEY tanımlı değil.');
      const { size } = await transferDriveFile(credential, origin, path.join(paths.asset(projectId, assetId), 'original'), {
        signal,
        onProgress: (fraction) => progress.set(key, fraction),
      });
      next = { ...asset, status: 'processing', size };
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof HttpError)) console.error(`Importing ${key} failed`, error);
      const message = error instanceof HttpError ? error.message : 'Dosya aktarılırken beklenmeyen bir hata oluştu.';
      next = { ...asset, status: 'failed', error: message };
    } finally {
      progress.delete(key);
    }
    await writeJson(assetFile(projectId, assetId), next);
    resume(projectId, next);
  });
}

function enqueuePreparation(projectId: string, assetId: string): void {
  const key = jobKey(projectId, assetId);
  queue.add(key, async (signal) => {
    const directory = paths.asset(projectId, assetId);
    const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
    if (asset?.status !== 'processing') return;
    let result: Partial<StoredAsset>;
    try {
      const prepared = await prepareMedia(path.join(directory, 'original'), directory, {
        signal,
        onProgress: (fraction) => progress.set(key, fraction),
      });
      result = { status: 'ready', kind: prepared.media.kind, prepared };
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof HttpError)) console.error(`Preparing ${key} failed`, error);
      const message = error instanceof HttpError ? error.message : 'Dosya işlenirken beklenmeyen bir hata oluştu.';
      result = { status: 'failed', error: message };
    } finally {
      progress.delete(key);
    }
    await writeJson(assetFile(projectId, assetId), { ...asset, ...result });
  });
}

/** `session` is the Google account connected now, which may be a newer connection than the one that failed. */
export async function retryAsset(projectId: string, assetId: string, session: string | null = null): Promise<Asset> {
  const asset = await readAsset(projectId, assetId);
  if (asset.status !== 'failed') return toAsset(projectId, asset);
  // An import that failed has not produced the file yet.
  const files = await listDirectory(paths.asset(projectId, assetId));
  const next: StoredAsset = { ...asset, status: files.includes('original') ? 'processing' : 'importing', error: null };
  if (asset.origin?.session && session) next.origin = { ...asset.origin, session };
  await writeJson(assetFile(projectId, assetId), next);
  resume(projectId, next);
  return toAsset(projectId, next);
}

export async function deleteAsset(projectId: string, assetId: string): Promise<void> {
  await readAsset(projectId, assetId);
  await stopWork(projectId, assetId);
  await rm(paths.asset(projectId, assetId), { recursive: true, force: true });
}

/** An import hands its file over to the preparation, so it has to stop first. */
async function stopWork(projectId: string, assetId: string): Promise<void> {
  await imports.cancel(jobKey(projectId, assetId));
  await queue.cancel(jobKey(projectId, assetId));
}

/** Stops all transfers and preparation of a project, before its folder is removed. */
export async function cancelPreparation(projectId: string): Promise<void> {
  const ids = await listDirectory(paths.media(projectId));
  await Promise.all(ids.map((assetId) => stopWork(projectId, assetId)));
}

/** Waits until every queued file has been handled. */
export async function preparationIdle(): Promise<void> {
  await imports.idle();
  await queue.idle();
}

/**
 * Gives another project the same media under the same ids. Hard links take no
 * extra space and stay valid when either project is deleted.
 */
export async function copyAssets(fromProjectId: string, toProjectId: string): Promise<void> {
  for (const asset of await listStoredAssets(fromProjectId)) {
    const source = paths.asset(fromProjectId, asset.id);
    const target = paths.asset(toProjectId, asset.id);
    await mkdir(target, { recursive: true });
    // Files still being written must not be shared, so the copy makes its own.
    const files = await listDirectory(source);
    const names = asset.status === 'ready' ? files : files.filter((name) => name === 'original');
    for (const name of names) {
      const from = path.join(source, name);
      // asset.json is written last, so a half-copied asset is never listed.
      if (name === 'asset.json' || !(await stat(from)).isFile()) continue;
      const to = path.join(target, name);
      try {
        await link(from, to);
      } catch (error) {
        if (hasErrorCode(error, 'EEXIST')) continue;
        // File systems without hard links need a real copy.
        await copyFile(from, to);
      }
    }
    await writeJson(path.join(target, 'asset.json'), asset);
  }
}
