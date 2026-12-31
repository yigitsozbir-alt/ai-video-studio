import { access, copyFile, link, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { coverFrames } from '../core/cover.ts';
import { assetOf, documentDuration, type ProjectDocument } from '../core/document.ts';
import type { ExportJob, ExportQuality, ExportResolution, ExportStage } from '../core/export.ts';
import { HOST } from '../core/host.ts';
import { createId } from '../core/ids.ts';
import { outputSize } from '../remotion/props.ts';
import type { RenderJob, RenderReport } from '../worker/messages.ts';
import { listStoredAssets, mediaFile, type StoredAsset } from './asset-store.ts';
import { config } from './config.ts';
import { makeFilmCover } from './cover.ts';
import { HttpError } from './errors.ts';
import { listDirectory, putInPlace, readJson, remove, writeJson } from './files.ts';
import { withLock } from './lock.ts';
import { paths } from './paths.ts';
import { fingerprintOf, getProject } from './projects.ts';
import { JobQueue } from './queue.ts';
import { singleton } from './singleton.ts';
import { removeFolder } from './trash.ts';
import { runInProcess } from './worker-process.ts';

type StoredExport = Omit<ExportJob, 'stage' | 'progress' | 'url' | 'coverUrl'> & {
  /** What the timeline looked like. Missing in the records of older versions. */
  timeline?: string;
  /** Seconds that could be the cover. Missing in the records of older versions. */
  moments?: number[];
};

const CRF: Record<ExportQuality, number> = { standard: 23, high: 17 };
/** The cover is one of so many pictures. */
const MOMENTS = 8;

// One at a time: a single render already uses every core.
const queue = singleton('export-queue', () => new JobQueue(() => 1));
const progress = singleton('export-progress', () => new Map<string, { stage: ExportStage; fraction: number }>());

/** Folder of the files that are in the video, and the beginning of the names of what is still being written. */
const SOURCES = 'source';
const UNFINISHED = 'video.partial.mp4';

const jobKey = (projectId: string, jobId: string) => `${projectId}/${jobId}`;
const jobFile = (projectId: string, jobId: string) => path.join(paths.export(projectId, jobId), 'job.json');
const videoFile = (projectId: string, jobId: string) => path.join(paths.export(projectId, jobId), 'video.mp4');

function toJob(projectId: string, { timeline: _timeline, moments: _moments, ...stored }: StoredExport): ExportJob {
  const current = progress.get(jobKey(projectId, stored.id));
  const address = stored.status === 'done' ? `/api/projects/${projectId}/exports/${stored.id}` : null;
  return {
    ...stored,
    stage: current?.stage ?? null,
    progress: stored.status === 'done' ? 1 : (current?.fraction ?? 0),
    url: address && `${address}/file`,
    coverUrl: address && `${address}/cover`,
  };
}

/** Newest first. */
export async function listExports(projectId: string): Promise<ExportJob[]> {
  return (await storedExports(projectId)).map((job) => toJob(projectId, job));
}

/** What was rendered from exactly this timeline: a finished video, or else the newest attempt. */
export async function exportOf(projectId: string, document: ProjectDocument): Promise<ExportJob | null> {
  const timeline = lookOf(document, await listStoredAssets(projectId));
  const same = (await storedExports(projectId)).filter((job) => job.timeline === timeline);
  const job = same.find(({ status }) => status === 'done') ?? same[0];
  return job ? toJob(projectId, job) : null;
}

/** The same for timelines that look and sound the same. Turning a file changes every timeline that plays it. */
function lookOf(document: ProjectDocument, assets: readonly StoredAsset[]): string {
  const used = usedIn(document);
  const turned = assets.filter(({ id, turn }) => turn && used.has(id)).map(({ id, turn }) => `${id} ${turn}`);
  return [fingerprintOf(document), ...turned.toSorted()].join(', ');
}

const usedIn = (document: ProjectDocument): Set<string | null> => new Set(document.tracks.flatMap((track) => track.clips.map(assetOf)));

async function storedExports(projectId: string): Promise<StoredExport[]> {
  const ids = await listDirectory(paths.exports(projectId));
  const jobs = await Promise.all(
    ids.map(async (id) => {
      // Asked first, because a job is in the queue from before its record exists until after its result is written.
      const isQueued = queue.has(jobKey(projectId, id));
      const job = await readJson<StoredExport>(jobFile(projectId, id));
      if (!job || isQueued || job.status === 'done' || job.status === 'failed') return job;
      return finish(projectId, job, { status: 'failed', error: HOST.words.exportInterrupted });
    }),
  );
  return jobs.filter((job) => job !== null).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function finish(projectId: string, job: StoredExport, change: Partial<StoredExport>): Promise<StoredExport> {
  const next = { ...job, ...change };
  const directory = paths.export(projectId, job.id);
  for (const name of await listDirectory(directory)) {
    if (name === SOURCES || name.startsWith(UNFINISHED)) await remove(path.join(directory, name));
  }
  await writeJson(jobFile(projectId, job.id), next);
  return next;
}

export async function createExport(
  projectId: string,
  request: { document: ProjectDocument; resolution: ExportResolution; quality: ExportQuality },
): Promise<ExportJob> {
  await getProject(projectId);
  const { document, resolution, quality } = request;
  const frames = documentDuration(document);
  if (frames === 0) throw new HttpError(400, 'empty_timeline', 'Zaman çizelgesi boş. Önce bir klip ekleyin.');
  const assets = await requireAssets(projectId, document);

  const { fps, aspect } = document.settings;
  const job: StoredExport = {
    id: createId(),
    name: document.name,
    status: 'queued',
    error: null,
    createdAt: new Date().toISOString(),
    resolution,
    quality,
    ...outputSize(aspect, resolution),
    fps,
    duration: frames / fps,
    size: null,
    timeline: lookOf(document, assets),
    moments: coverFrames(document, MOMENTS).map((frame) => frame / fps),
  };
  const directory = paths.export(projectId, job.id);
  const files = await collectSources(projectId, assets, path.join(directory, SOURCES));
  await enqueue(projectId, job, {
    document,
    files,
    output: path.join(directory, UNFINISHED),
    parts: paths.parts(projectId),
    shortSide: resolution,
    crf: CRF[quality],
    concurrency: config.renderConcurrency,
    browserExecutable: config.renderBrowser,
    licenseKey: config.remotionLicenseKey,
  });
  return toJob(projectId, job);
}

async function requireAssets(projectId: string, document: ProjectDocument): Promise<StoredAsset[]> {
  const stored = new Map((await listStoredAssets(projectId)).map((asset) => [asset.id, asset]));
  const used = usedIn(document);
  used.delete(null);
  return Array.from(used as Set<string>, (id) => {
    const asset = stored.get(id);
    if (!asset) throw new HttpError(409, 'media_missing', 'Projede kullanılan bir medya silinmiş.');
    if (asset.status !== 'ready') {
      throw new HttpError(409, 'media_not_ready', `“${asset.name}” henüz hazır değil. Hazırlanınca yeniden deneyin.`);
    }
    return asset;
  });
}

/** Links the files into the job, so deleting media cannot break a running export. */
async function collectSources(projectId: string, assets: StoredAsset[], target: string): Promise<RenderJob['files']> {
  await mkdir(target, { recursive: true });
  const files: RenderJob['files'] = {};
  for (const asset of assets) {
    const { id, prepared, speech, turn = 0 } = asset;
    if (!prepared) continue;
    const take = async (name: string | null | undefined): Promise<string | null> => {
      if (!name) return null;
      const from = mediaFile(projectId, asset, name);
      const to = path.join(target, `${id}-${name}`);
      await link(from, to).catch(() => copyFile(from, to));
      return to;
    };
    files[id] = {
      picture: await take(prepared.renderPicture),
      audio: await take(prepared.hasAudioFile ? 'audio.m4a' : null),
      media: prepared.media,
      speech: speech ?? null,
      turn,
    };
  }
  return files;
}

/** Resolves once the job is written down. */
function enqueue(projectId: string, queued: StoredExport, render: Omit<RenderJob, 'earlier'>): Promise<void> {
  const key = jobKey(projectId, queued.id);
  const isWritten = writeJson(jobFile(projectId, queued.id), queued);
  queue.add(key, async (signal) => {
    const job: StoredExport = { ...queued, status: 'rendering' };
    try {
      await isWritten;
      await writeJson(jobFile(projectId, job.id), job);
      const finished = (await storedExports(projectId)).filter(({ status }) => status === 'done');
      const earlier = finished.map(({ id }) => paths.export(projectId, id));
      await runInProcess<RenderJob, RenderReport>('render-worker', { ...render, earlier }, {
        signal,
        onReport: (report) => progress.set(key, report),
      });
      const video = videoFile(projectId, job.id);
      await putInPlace(render.output, video);
      await finish(projectId, job, { status: 'done', size: (await stat(video)).size });
      // All of them are in the video now.
      await remove(paths.parts(projectId));
    } catch (error) {
      // Cancelled means deleted: whoever asked for it removes the folder.
      if (signal.aborted) return;
      console.error(`Export ${key} failed:`, error);
      await finish(projectId, job, { status: 'failed', error: explain(error) });
    } finally {
      progress.delete(key);
    }
  });
  return isWritten;
}

/** Turns an unexpected error into words that help. Null when nothing is known about it. */
export function knownCause(error: unknown): string | null {
  const text = String(error);
  if (/ENOSPC|No space left/i.test(text)) return HOST.words.isFull;
  if (/browser|chrom/i.test(text) && /download|launch|executable|ENOENT/i.test(text)) {
    return 'Görüntüyü çizen Chrome başlatılamadı. README’deki “Sorun giderme” bölümüne bakın.';
  }
  return null;
}

const explain = (error: unknown): string => knownCause(error) ?? HOST.words.exportFailed;

/** Cancels the job if it is still running and removes the video. */
export async function deleteExport(projectId: string, jobId: string): Promise<void> {
  await requireExport(projectId, jobId);
  await queue.instead(jobKey(projectId, jobId), () => removeFolder(paths.export(projectId, jobId)));
}

async function requireExport(projectId: string, jobId: string): Promise<StoredExport> {
  const job = await readJson<StoredExport>(jobFile(projectId, jobId));
  if (!job) throw new HttpError(404, 'export_not_found', 'Dışa aktarma bulunamadı. Silinmiş olabilir.');
  return job;
}

export async function getExport(projectId: string, jobId: string): Promise<ExportJob> {
  return toJob(projectId, await requireExport(projectId, jobId));
}

async function requireFinished(projectId: string, jobId: string): Promise<StoredExport> {
  const job = await requireExport(projectId, jobId);
  if (job.status !== 'done') throw new HttpError(409, 'export_not_ready', 'Video henüz hazır değil.');
  return job;
}

export async function finishedExport(projectId: string, jobId: string): Promise<{ file: string; downloadName: string }> {
  const job = await requireFinished(projectId, jobId);
  // Characters that Windows does not allow in file names.
  const name = job.name.replace(/[\\/:*?"<>|]/g, '-');
  return { file: videoFile(projectId, jobId), downloadName: `${name}.mp4` };
}

/** The picture of a finished video. It is made when somebody first wants to see it. */
export async function exportCover(projectId: string, jobId: string): Promise<string> {
  const { duration, width, height, ...job } = await requireFinished(projectId, jobId);
  const film = { file: videoFile(projectId, jobId), duration, width, height };
  const moments = job.moments ?? Array.from({ length: MOMENTS }, (_, index) => ((index + 0.5) / MOMENTS) * duration);
  const cover = path.join(paths.export(projectId, jobId), 'cover.webp');
  try {
    await withLock(`cover ${jobKey(projectId, jobId)}`, () => access(cover).catch(() => makeFilmCover(film, moments, cover)));
  } catch (error) {
    // Somebody may have deleted the video while its picture was being made.
    await requireExport(projectId, jobId);
    throw error;
  }
  return cover;
}

/** Stops every export of a project and runs a task that removes them. */
export const withoutExports = <T>(projectId: string, task: () => Promise<T>): Promise<T> => queue.instead(projectId, task);

/** Waits until every queued export has been handled. */
export function exportsIdle(): Promise<void> {
  return queue.idle();
}
