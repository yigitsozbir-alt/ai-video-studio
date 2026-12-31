import { link, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { addTurns, isPending, type Asset, type AssetKind, type AssetStatus, type MadeSound, type QuarterTurns } from '../core/asset.ts';
import { createId } from '../core/ids.ts';
import { analysisIdle, needsAnalysis, requestAnalysis, withoutAnalysis } from './analysis.ts';
import { assetFile, listStoredAssets, mediaFile, readAsset, updateAsset, type DriveOrigin, type StoredAsset } from './asset-store.ts';
import { config } from './config.ts';
import { hasErrorCode, HttpError } from './errors.ts';
import { copyInPlace, listDirectory, putInPlace, readJson, remove, writeJson } from './files.ts';
import { accountCredential } from './google/account.ts';
import { linkCredential } from './google/api.ts';
import { transferDriveFile } from './google/download.ts';
import { prepareMedia } from './ingest.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import { getProject } from './projects.ts';
import { JobQueue } from './queue.ts';
import { singleton } from './singleton.ts';
import { removeFolder } from './trash.ts';

const queue = singleton('media-queue', () => new JobQueue(() => config.mediaConcurrency));
/** Transfers mostly wait for the network, so they do not take a place among the FFmpeg jobs. */
const imports = singleton('import-queue', () => new JobQueue(() => 3));
const progress = singleton('media-progress', () => new Map<string, number>());

/** Restarts of the server after which a file is given up, in case it is the reason for them. */
const MOST_ATTEMPTS = 3;

/** Every preparation gets a folder of its own, because browsers may still be playing what is in the one before. */
const FOLDER = 'prepared-';

const jobKey = (projectId: string, assetId: string) => `${projectId}/${assetId}`;

/** Files a browser may request, with their type. The original is never served. */
const PUBLIC_FILES: Record<string, string> = {
  'preview.mp4': 'video/mp4',
  'preview.webp': 'image/webp',
  'audio.m4a': 'audio/mp4',
  'cover.jpg': 'image/jpeg',
  'strip.jpg': 'image/jpeg',
  'peaks.bin': 'application/octet-stream',
};

interface PublicFile {
  file: string;
  contentType: string;
  /** Whether this address will always give the same. */
  immutable: boolean;
}

/** `turn` is how the picture is turned according to the address. */
export async function publicFile(projectId: string, assetId: string, name: string, turn: number): Promise<PublicFile> {
  const contentType = Object.hasOwn(PUBLIC_FILES, name) ? PUBLIC_FILES[name] : undefined;
  const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
  if (!contentType || !asset) throw new HttpError(404, 'not_found', 'Dosya bulunamadı.');
  // An address from before somebody turned the picture gives what there is now.
  const immutable = (asset.prepared?.turn ?? 0) === turn;
  return { file: mediaFile(projectId, asset, name), contentType, immutable };
}

function toAsset(projectId: string, stored: StoredAsset): Asset {
  const { prepared } = stored;
  // Browsers keep these files for good, so another picture needs another address.
  const version = prepared?.turn ? `?turn=${prepared.turn}` : '';
  const url = (name: string) => `/api/projects/${projectId}/media/${stored.id}/${name}${version}`;
  return {
    id: stored.id,
    name: stored.name,
    kind: stored.kind,
    status: stored.status,
    progress: stored.status === 'ready' ? 1 : (progress.get(jobKey(projectId, stored.id)) ?? 0),
    error: stored.error,
    size: stored.size,
    createdAt: stored.createdAt,
    made: stored.made ?? null,
    turn: stored.turn ?? 0,
    missingTurn: addTurns(stored.turn ?? 0, -(prepared?.turn ?? 0)),
    media: prepared?.media ?? null,
    pictureUrl: prepared?.picture ? url(prepared.picture) : null,
    audioUrl: prepared?.hasAudioFile ? url('audio.m4a') : null,
    coverUrl: prepared?.picture ? url('cover.jpg') : null,
    strip: prepared?.strip ? { url: url('strip.jpg'), ...prepared.strip } : null,
    waveform: prepared?.peaksPerSecond ? { url: url('peaks.bin'), peaksPerSecond: prepared.peaksPerSecond } : null,
    speech: stored.speech ?? null,
  };
}

export async function listAssets(projectId: string): Promise<Asset[]> {
  const assets = await listStoredAssets(projectId);
  for (const asset of assets) {
    // Work that a server restart interrupted starts again when it is next needed.
    resume(projectId, asset);
  }
  if (assets.some(needsAnalysis)) requestAnalysis(projectId);
  return assets.map((asset) => toAsset(projectId, asset));
}

/** Address of a picture that stands for a file. Null when there is none. */
export async function coverOf(projectId: string, assetId: string): Promise<string | null> {
  const asset = await readJson<StoredAsset>(assetFile(projectId, assetId));
  return asset && toAsset(projectId, asset).coverUrl;
}

function guessKind(name: string): AssetKind {
  const extension = path.extname(name).toLowerCase();
  if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.aif', '.aiff'].includes(extension)) {
    return 'audio';
  }
  return ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic', '.heif', '.tif', '.tiff'].includes(extension) ? 'image' : 'video';
}

function newAsset(name: string, kind: AssetKind, size: number, status: AssetStatus, time = Date.now()): StoredAsset {
  const createdAt = new Date(time).toISOString();
  return { id: createId(), name, kind, status, error: null, size, createdAt, prepared: null };
}

/** Takes ownership of an uploaded file and starts preparing it. */
export async function addAsset(projectId: string, upload: { file: string; name: string; size: number; time?: number }): Promise<Asset> {
  await getProject(projectId);
  const asset = newAsset(upload.name, guessKind(upload.name), upload.size, 'processing', upload.time);
  const directory = paths.asset(projectId, asset.id);
  await mkdir(directory, { recursive: true });
  await putInPlace(upload.file, path.join(directory, 'original'));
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

/** A sound that the AI made. */
export interface NewSound {
  id: string;
  name: string;
  made: MadeSound;
  /** Holds the recording as `original`, and everything that is known about it. */
  directory: string;
}

/** Adds sounds that the project does not have yet, and waits until they can be played. */
export async function addSounds(projectId: string, sounds: readonly NewSound[], signal: AbortSignal): Promise<void> {
  const known = new Map((await listStoredAssets(projectId)).map((asset) => [asset.id, asset]));
  for (const { id, name, made, directory: from } of sounds) {
    if (known.get(id)?.status === 'ready') continue;
    const directory = paths.asset(projectId, id);
    await mkdir(directory, { recursive: true });
    for (const file of await listDirectory(from)) await copyInPlace(path.join(from, file), path.join(directory, file));
    const { size } = await stat(path.join(directory, 'original'));
    const asset: StoredAsset = { ...newAsset(name, 'audio', size, 'processing'), id, made };
    await writeJson(assetFile(projectId, id), asset);
    resume(projectId, asset);
  }
  for (const { id } of sounds) {
    while (isPending(await readAsset(projectId, id))) await sleep(100, undefined, { signal });
    const { status, name, error } = await readAsset(projectId, id);
    if (status === 'failed') throw new HttpError(500, 'sound_failed', `“${name}” projeye eklenemedi. ${error ?? ''}`.trim());
  }
}

/** Goes on with transfers and preparations that a restart interrupted. */
export async function resumeAssets(projectId: string): Promise<void> {
  for (const asset of await listStoredAssets(projectId)) resume(projectId, asset);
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
    const { attempts = 0 } = asset;
    if (attempts >= MOST_ATTEMPTS) {
      const error = 'Sunucu bu dosya hazırlanırken birkaç kez kapandı.';
      await updateAsset(projectId, assetId, { status: 'failed', error, attempts: 0 });
      return;
    }
    await updateAsset(projectId, assetId, { attempts: attempts + 1 });
    const fresh = path.join(directory, 'preparing');
    const folder = `${FOLDER}${createId()}`;
    let result: Partial<StoredAsset>;
    try {
      await remove(fresh);
      await mkdir(fresh);
      const prepared = await prepareMedia(path.join(directory, 'original'), fresh, {
        turn: asset.turn,
        signal,
        onProgress: (fraction) => progress.set(key, fraction),
      });
      signal.throwIfAborted();
      await putInPlace(fresh, path.join(directory, folder));
      result = { status: 'ready', kind: prepared.media.kind, prepared: { ...prepared, folder } };
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof HttpError)) console.error(`Preparing ${key} failed`, error);
      const message = error instanceof HttpError ? error.message : 'Dosya işlenirken beklenmeyen bir hata oluştu.';
      result = { status: 'failed', error: message };
    } finally {
      progress.delete(key);
      await remove(fresh);
    }
    await updateAsset(projectId, assetId, { ...result, attempts: 0 });
    if (result.status !== 'ready') return;
    requestAnalysis(projectId);
    await removeOutdated(directory, folder);
  });
}

/** Deletes what earlier preparations made. */
async function removeOutdated(directory: string, current: string): Promise<void> {
  for (const name of await listDirectory(directory)) {
    if (!name.startsWith(FOLDER) || name === current) continue;
    // Windows keeps what a program is still reading. That goes the next time, so nobody has to wait for it.
    await rm(path.join(directory, name), { recursive: true, force: true }).catch(() => {});
  }
}

/** Turns the picture of a file, for good and everywhere it is used. The file itself stays as it is. */
export function turnAsset(projectId: string, assetId: string, turn: QuarterTurns): Promise<Asset> {
  const key = jobKey(projectId, assetId);
  return withLock(`turn:${key}`, async () => {
    await readAsset(projectId, assetId);
    // Somebody may turn it further before it is ready.
    const next = await queue.instead(key, async () => {
      const { prepared } = await readAsset(projectId, assetId);
      if (!prepared?.picture) throw new HttpError(409, 'not_turnable', 'Bu dosya döndürülemez. Görüntüsü yok ya da henüz hazır değil.');
      const isThere = (prepared.turn ?? 0) === turn;
      const change = { turn, isOriented: true, status: isThere ? 'ready' : 'processing', error: null, attempts: 0 } as const;
      return (await updateAsset(projectId, assetId, change)) ?? (await readAsset(projectId, assetId));
    });
    resume(projectId, next);
    return toAsset(projectId, next);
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
  await withoutWork(projectId, jobKey(projectId, assetId), () => removeFolder(paths.asset(projectId, assetId)));
  requestAnalysis(projectId);
}

/** Stops all work on the media of a project and runs a task that removes them. */
export const withoutPreparation = <T>(projectId: string, task: () => Promise<T>): Promise<T> => withoutWork(projectId, projectId, task);

/** An import hands its file over to the preparation, and that to the analysis, so they stop in this order. */
const withoutWork = <T>(projectId: string, key: string, task: () => Promise<T>): Promise<T> =>
  imports.instead(key, () => queue.instead(key, () => withoutAnalysis(projectId, task)));

/** Waits until every queued file has been prepared and analysed. */
export async function preparationIdle(): Promise<void> {
  await imports.idle();
  await queue.idle();
  await analysisIdle();
}

/**
 * Gives another project the same media under the same ids. Hard links take no
 * extra space and stay valid when either project is deleted.
 */
export async function copyAssets(fromProjectId: string, toProjectId: string): Promise<void> {
  for (const { id } of await listStoredAssets(fromProjectId)) {
    // Copying others may have taken a while, and somebody may have turned or deleted this one since.
    const asset = await readJson<StoredAsset>(assetFile(fromProjectId, id));
    if (!asset) continue;
    const [source, target] = [paths.asset(fromProjectId, id), paths.asset(toProjectId, id)];
    // Files still being written must not be shared, so the copy makes its own.
    const prepared = asset.status === 'ready' ? asset.prepared : null;
    if (prepared?.folder) await shareFiles(path.join(source, prepared.folder), path.join(target, prepared.folder));
    await shareFiles(source, target, (name) => (prepared ? name !== 'asset.json' && !name.endsWith('.tmp') : name === 'original'));
    // This is written last, so a half-copied asset is never listed.
    await writeJson(assetFile(toProjectId, id), { ...asset, prepared });
  }
}

/** Gives another folder the files of this one, without those in folders inside. */
async function shareFiles(source: string, target: string, isWanted: (name: string) => boolean = () => true): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() || !isWanted(entry.name)) continue;
    const [from, to] = [path.join(source, entry.name), path.join(target, entry.name)];
    try {
      await link(from, to);
    } catch (error) {
      if (hasErrorCode(error, 'EEXIST')) continue;
      // File systems without hard links need a real copy.
      await copyInPlace(from, to);
    }
  }
}
