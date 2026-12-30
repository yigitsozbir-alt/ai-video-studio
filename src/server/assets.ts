import { copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Asset, AssetKind, AssetStatus } from '../core/asset.ts';
import { createId } from '../core/ids.ts';
import { config } from './config.ts';
import { hasErrorCode, HttpError } from './errors.ts';
import { listDirectory, readJson, writeJson } from './files.ts';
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
}

const queue = singleton('media-queue', () => new JobQueue(() => config.mediaConcurrency));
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
    if (asset.status === 'processing') enqueue(projectId, asset.id);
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

/** Takes ownership of an uploaded file and starts preparing it. */
export async function addAsset(projectId: string, upload: { file: string; name: string; size: number }): Promise<Asset> {
  await getProject(projectId);
  const asset: StoredAsset = {
    id: createId(),
    name: upload.name,
    kind: guessKind(upload.name),
    status: 'processing',
    error: null,
    size: upload.size,
    createdAt: new Date().toISOString(),
    prepared: null,
  };
  const directory = paths.asset(projectId, asset.id);
  await mkdir(directory, { recursive: true });
  await rename(upload.file, path.join(directory, 'original'));
  await writeJson(assetFile(projectId, asset.id), asset);
  enqueue(projectId, asset.id);
  return toAsset(projectId, asset);
}

function enqueue(projectId: string, assetId: string): void {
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

export async function retryAsset(projectId: string, assetId: string): Promise<Asset> {
  const asset = await readAsset(projectId, assetId);
  if (asset.status !== 'failed') return toAsset(projectId, asset);
  const next: StoredAsset = { ...asset, status: 'processing', error: null };
  await writeJson(assetFile(projectId, assetId), next);
  enqueue(projectId, assetId);
  return toAsset(projectId, next);
}

export async function deleteAsset(projectId: string, assetId: string): Promise<void> {
  await readAsset(projectId, assetId);
  await queue.cancel(jobKey(projectId, assetId));
  await rm(paths.asset(projectId, assetId), { recursive: true, force: true });
}

/** Stops all preparation work of a project, before its folder is removed. */
export async function cancelPreparation(projectId: string): Promise<void> {
  const ids = await listDirectory(paths.media(projectId));
  await Promise.all(ids.map((assetId) => queue.cancel(jobKey(projectId, assetId))));
}

/** Waits until every queued file has been handled. */
export function preparationIdle(): Promise<void> {
  return queue.idle();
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
    // Files still being written must not be shared, so the copy prepares its own.
    const names = asset.status === 'ready' ? await listDirectory(source) : ['original'];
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
