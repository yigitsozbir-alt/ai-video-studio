import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assetOf } from '../core/document.ts';
import { createId } from '../core/ids.ts';
import { partsOf, sceneOf, type Part, type Scene } from '../core/scene.ts';
import { clamp } from '../core/time.ts';
import { ffmpeg, type Toolchain } from '../server/ffmpeg.ts';
import { listDirectory, putInPlace, readJson } from '../server/files.ts';
import { mapLimited } from '../server/parallel.ts';
import { compositionFingerprint } from './bundle.ts';
import type { RenderJob } from './messages.ts';
import { reducePhotos } from './photos.ts';
import { openStudio, VIDEO_FORMAT } from './studio.ts';

/**
 * The picture of a film is drawn in parts. Each is a file that is named after
 * everything that decides how it looks, and one that exists is never drawn
 * again. So an export that was interrupted goes on where it stopped, and after
 * a change only the scenes that look different are drawn.
 */

/** Parts of a finished video, written next to it. */
export const PARTS_FILE = 'parts.json';

export interface NamedPart extends Part {
  name: string;
}

export interface DrawnPart extends NamedPart {
  file: string;
}

interface Setup {
  tools: Toolchain;
  signal: AbortSignal;
  /** Opening the browser, from 0 to 1. */
  onPreparing: (fraction: number) => void;
  onProgress: (fraction: number) => void;
}

/** Makes sure that every part of the film exists, and returns them in order. */
export async function drawParts(job: RenderJob, setup: Setup): Promise<DrawnPart[]> {
  const parts = await planParts(job);
  await mkdir(job.parts, { recursive: true });
  await takeFromEarlier(job, parts, setup);
  const present = new Set(await listDirectory(job.parts));
  const missing = unique(parts).filter(({ file }) => !present.has(path.basename(file)));
  if (missing.length > 0) await draw(job, missing, setup);
  return parts;
}

interface PlannedPart extends DrawnPart {
  scene: Scene;
}

async function planParts({ document, files, parts: folder, crf, shortSide }: RenderJob): Promise<PlannedPart[]> {
  const media = Object.fromEntries(Object.entries(files).map(([assetId, file]) => [assetId, file.media]));
  const composition = await compositionFingerprint();
  return partsOf(document).map((part) => {
    const scene = sceneOf(document, media, part);
    const sources = Array.from(new Set(scene.pieces.map(({ clip }) => assetOf(clip)))).map((assetId) => {
      const file = assetId === null ? undefined : files[assetId];
      return file && [assetId, path.basename(file.picture ?? ''), file.media, file.turn];
    });
    const look = JSON.stringify([composition, VIDEO_FORMAT, crf, shortSide, scene, sources]);
    const name = createHash('sha256').update(look).digest('hex').slice(0, 32);
    return { ...part, scene, name, file: path.join(folder, `${name}.mp4`) };
  });
}

/** A film can show the same twice. */
const unique = <P extends NamedPart>(parts: P[]): P[] => Array.from(new Map(parts.map((part) => [part.name, part])).values());

/** Takes the parts out of earlier videos of the project that already show them. */
async function takeFromEarlier({ document, earlier, parts: folder }: RenderJob, parts: PlannedPart[], setup: Setup): Promise<void> {
  const known = new Map<string, Part & { video: string }>();
  for (const directory of earlier) {
    const made = await readJson<NamedPart[]>(path.join(directory, PARTS_FILE)).catch(() => null);
    for (const part of made ?? []) known.set(part.name, { ...part, video: path.join(directory, 'video.mp4') });
  }
  const present = new Set(await listDirectory(folder));
  const wanted = unique(parts).filter(({ name, file }) => known.has(name) && !present.has(path.basename(file)));
  await mapLimited(wanted, 4, async ({ name, file }) => {
    const temporary = temporaryName(file);
    try {
      await takeOut(known.get(name)!, temporary, { ...setup, fps: document.settings.fps });
      await putInPlace(temporary, file);
    } catch (error) {
      setup.signal.throwIfAborted();
      // It may have been deleted in the meantime. Then the part is drawn.
      console.warn(`Could not take a part out of ${known.get(name)!.video}:`, error);
    }
  });
}

/** A part begins with a complete picture, so it can be copied out of a video as it is. */
export async function takeOut(
  { video, from, until }: Part & { video: string },
  output: string,
  { tools, signal, fps }: { tools: Toolchain; signal: AbortSignal; fps: number },
): Promise<void> {
  const outputs = ['-map', '0:v:0', '-c', 'copy', '-frames:v', String(until - from), '-f', 'mp4', output];
  await ffmpeg(tools, video, outputs, { signal, inputOptions: ['-ss', (from / fps).toFixed(6)] });
}

/**
 * How many browsers draw at the same time. One of them never uses much more
 * than a core, but it needs memory for its share of the videos.
 */
export function browsersFor(shortSide: number, { cores, memory } = machine()): number {
  // It takes about 60 % of this. The rest is for the app, for speech models and for whatever else runs here.
  const gigabytes = shortSide > 1080 ? 4 : 2.7;
  return clamp(Math.floor(memory / gigabytes), 1, cores);
}

/** What this process may use, which can be less than there is. Memory in gigabytes. */
function machine(): { cores: number; memory: number } {
  const memory = Math.min(os.totalmem(), process.constrainedMemory() || Number.POSITIVE_INFINITY);
  return { cores: os.availableParallelism(), memory: memory / 2 ** 30 };
}

async function draw(job: RenderJob, missing: PlannedPart[], { signal, onPreparing, onProgress }: Setup): Promise<void> {
  const { browserExecutable, crf, shortSide, licenseKey } = job;
  const files = await reducePhotos(job.files, missing.map(({ scene }) => scene), { shortSide, signal });
  const studio = await openStudio({ files, browserExecutable, signal, onProgress: onPreparing });
  const lengths = missing.map(({ from, until }) => until - from);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const done = lengths.map(() => 0);
  const report = (index: number, fraction: number) => {
    done[index] = lengths[index]! * fraction;
    onProgress(done.reduce((sum, frames) => sum + frames, 0) / total);
  };
  try {
    await mapLimited(missing, job.concurrency ?? browsersFor(shortSide), async ({ scene, file }, index) => {
      const output = temporaryName(file);
      await studio.renderVideo(scene, {
        ...{ crf, shortSide, licenseKey, output },
        onProgress: (fraction) => report(index, fraction),
      });
      await putInPlace(output, file);
      report(index, 1);
    });
  } finally {
    await studio.close();
  }
}

/** A name that is not that of a finished part, so what was interrupted is not mistaken for one. */
const temporaryName = (file: string): string => file.replace(/\.mp4$/, `.${createId(8)}.mp4`);
