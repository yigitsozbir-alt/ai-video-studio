import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as coverRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/cover/route.ts';
import * as exportFileRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/file/route.ts';
import * as exportRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/route.ts';
import * as exportsRoute from '../../src/app/api/projects/[projectId]/exports/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import type { Asset } from '../../src/core/asset.ts';
import {
  createDocument,
  createTrack,
  DEFAULT_LAYOUT,
  type Clip,
  type ClipLayout,
  type ProjectDocument,
  type Track,
  type VideoClip,
} from '../../src/core/document.ts';
import type { ExportJob } from '../../src/core/export.ts';
import { partsOf, type Part } from '../../src/core/scene.ts';
import { createClip } from '../../src/core/timeline.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { exportsIdle } from '../../src/server/exports.ts';
import { sharp } from '../../src/server/sharp.ts';
import { call, createProject, expectFailure, listMedia, upload } from '../support/api.ts';
import { ffmpegBundled, makeVideo, pictureTimes, readFrames, readSound, temporaryDirectory, tone, toneLevel, wav } from '../support/media.ts';

const BROWSER = installedHeadlessShell();
let root: string;
let remove: () => Promise<void>;
let projectId: string;
let first: Asset;
let second: Asset;
let overlay: Asset;
let music: Asset;
let photo: Asset;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('export'));
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  const file = (name: string) => path.join(root, name);
  const [one, two, three] = await Promise.all([
    makeVideo(file('one.mp4'), { id: 1, frames: 60, sound: tone(440) }),
    makeVideo(file('two.mp4'), { id: 2, frames: 60, sound: tone(880) }),
    makeVideo(file('three.mp4'), { id: 3, frames: 60 }),
  ]);
  const green = await sharp({ create: { width: 160, height: 90, channels: 3, background: '#20a040' } }).png().toBuffer();
  ({ id: projectId } = await createProject('Yaz: tatil/2026'));
  first = await upload(projectId, await readFile(one), 'one.mp4');
  second = await upload(projectId, await readFile(two), 'two.mp4');
  overlay = await upload(projectId, await readFile(three), 'three.mp4');
  music = await upload(projectId, wav(2, tone(1500)), 'music.wav');
  photo = await upload(projectId, green, 'photo.png');
  await preparationIdle();
  [first, second, overlay, music, photo] = (await listMedia(projectId)) as [Asset, Asset, Asset, Asset, Asset];
});
afterAll(async () => {
  await exportsIdle();
  await remove();
});

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv('RENDER_BROWSER_EXECUTABLE', BROWSER);
});

type Placement = Partial<Omit<VideoClip, 'kind' | 'layout'>> & { layout?: Partial<ClipLayout> };

function clip(asset: Asset, { layout, ...placement }: Placement): Clip {
  const base = createClip(asset.id, asset.media!, 30);
  return { ...base, ...placement, ...(layout ? { layout: { ...DEFAULT_LAYOUT, ...layout } } : {}) } as Clip;
}

function track(kind: Track['kind'], clips: Clip[], change: Partial<Track> = {}): Track {
  return { ...createTrack(kind), clips, ...change };
}

function documentOf(tracks: Track[], settings: Partial<ProjectDocument['settings']> = {}): ProjectDocument {
  const empty = createDocument('Yaz: tatil/2026');
  return { ...empty, settings: { ...empty.settings, ...settings }, tracks };
}

const start = (document: ProjectDocument, resolution = 720, project = projectId) =>
  call(exportsRoute.POST, 'POST', { projectId: project }, { body: { document, resolution, quality: 'high' } });

const listExports = async (project = projectId) =>
  ((await (await call(exportsRoute.GET, 'GET', { projectId: project })).json()) as { exports: ExportJob[] }).exports;

async function startOk(document: ProjectDocument, resolution?: number): Promise<ExportJob> {
  const response = await start(document, resolution);
  expect(response.status).toBe(201);
  return ((await response.json()) as { export: ExportJob }).export;
}

async function download(job: ExportJob): Promise<string> {
  const finished = (await listExports()).find(({ id }) => id === job.id)!;
  expect(finished).toMatchObject({ status: 'done', progress: 1, error: null });
  const response = await call(exportFileRoute.GET, 'GET', { projectId, jobId: job.id }, { query: '?download' });
  expect(response.headers.get('content-type')).toBe('video/mp4');
  expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''Yaz-%20tatil-2026.mp4");
  const content = Buffer.from(await response.arrayBuffer());
  expect(content.length).toBe(finished.size);
  const file = path.join(root, `${job.id}.mp4`);
  await writeFile(file, content);
  expect(await pictureTimes(file)).toEqual(Array.from({ length: Math.round(job.duration * job.fps) }, (_, index) => index));
  return file;
}

const numbered = (id: number, from: number, count: number) =>
  Array.from({ length: count }, (_, index) => `${id}:${from + index}`);

describe('exporting', () => {
  it('writes exactly the frames and sounds of the timeline', async () => {
    const document = documentOf([
      track('video', [
        clip(overlay, { start: 10, duration: 20, sourceStart: 5, layout: { scale: 0.3, x: 0.3, y: 0.3 } }),
      ]),
      track('video', [
        clip(first, { start: 0, duration: 20, sourceStart: 10 }),
        clip(second, { start: 20, duration: 25, sourceStart: 30 }),
        clip(first, { start: 45, duration: 15, muted: true }),
      ]),
      track('audio', [clip(music, { start: 30, duration: 30, volume: 0.5, fadeOut: 15 })]),
      track('audio', [clip(music, { start: 0, duration: 60 })], { muted: true }),
    ]);
    const job = await startOk(document);
    expect(job).toMatchObject({ status: 'queued', width: 1280, height: 720, fps: 30, duration: 2 });
    // The export keeps its own hold of the files, so this must not disturb it.
    await call(assetRoute.DELETE, 'DELETE', { projectId, assetId: overlay.id });
    await exportsIdle();
    const file = await download(job);

    expect(await readFrames(file)).toEqual([...numbered(1, 10, 20), ...numbered(2, 30, 25), ...numbered(1, 0, 15)]);
    const corner = { left: 832, top: 468, width: 384, height: 216 };
    expect((await readFrames(file, { crop: corner })).slice(10, 30)).toEqual(numbered(3, 5, 20));

    const sound = await readSound(file);
    expect(sound.data.length / sound.rate).toBeCloseTo(2, 1);
    const level = (frequency: number, from: number, to: number) => toneLevel(sound, frequency, from, to);
    expect(level(440, 0.05, 0.64)).toBeCloseTo(0.5, 1);
    expect(level(440, 0.69, 1.95)).toBeLessThan(0.01);
    expect(level(880, 0.05, 0.64)).toBeLessThan(0.01);
    expect(level(880, 0.69, 1.47)).toBeCloseTo(0.5, 1);
    expect(level(880, 1.53, 1.95)).toBeLessThan(0.01);
    expect(level(1500, 0.05, 0.95)).toBeLessThan(0.01);
    expect(level(1500, 1.05, 1.45)).toBeCloseTo(0.25, 2);
    expect(level(1500, 1.74, 1.76)).toBeCloseTo(0.125, 1);
    expect(level(1500, 1.95, 1.99)).toBeLessThan(0.03);

    // Nothing but the video and its record is left behind.
    const folder = path.join(root, 'data/projects', projectId, 'exports', job.id);
    expect((await readdir(folder)).toSorted()).toEqual(['job.json', 'parts.json', 'video.mp4']);
    await expect(readdir(path.join(root, 'data/projects', projectId, 'parts'))).rejects.toThrow();
  });

  it('draws a longer film in parts, and after a change only those that look different', async () => {
    const shots = Array.from({ length: 16 }, (_, index) =>
      clip(index % 2 ? second : first, { start: index * 30, duration: 30, sourceStart: index, muted: true }),
    );
    const film = (last: Placement = {}, volume = 0.5) =>
      documentOf([
        track('video', shots.with(-1, { ...shots.at(-1)!, ...last } as Clip)),
        track('audio', [clip(music, { start: 0, duration: 60, volume })]),
      ]);
    const framesOf = (document: ProjectDocument) =>
      document.tracks[0]!.clips.flatMap((shot) => numbered((shot as VideoClip).assetId === first.id ? 1 : 2, (shot as VideoClip).sourceStart, shot.duration));
    const parts = path.join(root, 'data/projects', projectId, 'parts');
    const render = async (document: ProjectDocument) => {
      const { id } = await startOk(document);
      await exportsIdle();
      return (await listExports()).find((job) => job.id === id)!;
    };

    const whole = await render(film());
    expect(partsOf(film()).length).toBeGreaterThan(1);
    expect(await readFrames(await download(whole))).toEqual(framesOf(film()));

    // Without a browser nothing can be drawn, and other music needs none.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('RENDER_BROWSER_EXECUTABLE', path.join(root, 'no-browser'));
    const quieter = await download(await render(film({}, 0.1)));
    expect(await readFrames(quieter)).toEqual(framesOf(film()));
    expect(toneLevel(await readSound(quieter), 1500, 0.2, 1.8)).toBeCloseTo(0.05, 2);

    const changed = film({ sourceStart: 25 });
    expect(await render(changed)).toMatchObject({ status: 'failed', error: expect.stringContaining('Chrome') });
    const kept = await readdir(parts);
    expect(kept).toHaveLength(partsOf(changed).length - 1);

    // The next attempt goes on with what is there already.
    vi.stubEnv('RENDER_BROWSER_EXECUTABLE', BROWSER);
    const [{ until }] = partsOf(changed) as [Part];
    const { name } = (JSON.parse(await readFile(path.join(root, 'data/projects', projectId, 'exports', whole.id, 'parts.json'), 'utf8')) as Array<{ name: string }>)[0]!;
    expect(kept).toContain(`${name}.mp4`);
    const likeRemotion = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-video_track_timescale', '90000'];
    const planted = { id: 9, width: 1280, height: 720, encode: likeRemotion };
    await makeVideo(path.join(parts, `${name}.mp4`), { ...planted, frames: until });
    const finished = await download(await render(changed));
    expect(await readFrames(finished)).toEqual([...numbered(9, 0, until), ...framesOf(changed).slice(until)]);
    await expect(readdir(parts)).rejects.toThrow();

    // A part that lacks a picture is not used.
    await mkdir(parts);
    await makeVideo(path.join(parts, `${name}.mp4`), { ...planted, id: 8, frames: until - 1 });
    const frames = await readFrames(await download(await render(changed)));
    expect(frames.filter((frame) => frame.startsWith('8:'))).toEqual([]);
    expect(frames.slice(until)).toEqual(framesOf(changed).slice(until));
  }, 240_000);

  it('keeps colours, fits pictures and fades to the background', async () => {
    const document = documentOf(
      [track('video', [clip(photo, { start: 0, duration: 21, fadeOut: 10, layout: { scale: 0.5 } })])],
      { aspect: '9:16', background: '#c83232' },
    );
    const job = await startOk(document);
    expect(job).toMatchObject({ width: 720, height: 1280 });
    await exportsIdle();
    const file = await download(job);
    const pixel = async (frame: number, x: number, y: number) => {
      const png = await ffmpegBundled([
        ...['-ss', String(Math.max(0, frame - 0.5) / 30), '-i', file, '-frames:v', '1'],
        ...['-vf', 'zscale=matrixin=709:matrix=gbr:rangein=limited:range=full,format=gbrp', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
      ]);
      const { data } = await sharp(png).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      return [...data];
    };
    const near = (actual: number[], expected: number[]) =>
      expect(Math.max(...actual.map((value, index) => Math.abs(value - expected[index]!)))).toBeLessThanOrEqual(4);
    const green = [0x20, 0xa0, 0x40];
    const red = [0xc8, 0x32, 0x32];
    // The 16:9 photo at half size is 360 by about 202 pixels in the middle.
    near(await pixel(0, 360, 640), green);
    near(await pixel(0, 200, 550), green);
    near(await pixel(0, 170, 640), red);
    near(await pixel(0, 360, 520), red);
    near(await pixel(16, 360, 640), green.map((value, index) => (value + red[index]!) / 2));
  });

  it('has a cover, also when it opens on black', async () => {
    const cover = async (job: ExportJob) => {
      const response = await call(coverRoute.GET, 'GET', { projectId, jobId: job.id });
      expect(response.headers.get('content-type')).toBe('image/webp');
      return Buffer.from(await response.arrayBuffer());
    };
    const late = await startOk(documentOf([track('video', [clip(photo, { start: 60, duration: 30 })])]));
    await expectFailure(await call(coverRoute.GET, 'GET', { projectId, jobId: late.id }), 409, 'export_not_ready');
    const single = await startOk(documentOf([track('video', [clip(photo, { start: 0, duration: 1 })])]));
    await exportsIdle();
    for (const job of [late, single]) {
      // Whoever asks first or at the same time gets the same picture.
      const [picture, same] = await Promise.all([cover(job), cover(job)]);
      expect(picture.equals(same)).toBe(true);
      const { data, info } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([1280, 720]);
      const middle = (360 * 1280 + 640) * info.channels;
      const distance = [0x20, 0xa0, 0x40].map((value, index) => Math.abs(value - data[middle + index]!));
      expect(Math.max(...distance)).toBeLessThan(12);
    }
    await expectFailure(await call(coverRoute.GET, 'GET', { projectId, jobId: 'yok00000' }), 404, 'export_not_found');
  });

  it('can be cancelled', async () => {
    const job = await startOk(documentOf([track('video', [clip(photo, { start: 0, duration: 30 * 120 })])]));
    await vi.waitFor(
      async () => expect((await listExports()).find(({ id }) => id === job.id)?.progress).toBeGreaterThan(0.005),
      { timeout: 40_000, interval: 100 },
    );
    const started = performance.now();
    const response = await call(exportRoute.DELETE, 'DELETE', { projectId, jobId: job.id });
    expect(response.status).toBe(204);
    expect(performance.now() - started).toBeLessThan(5000);
    expect((await listExports()).map(({ id }) => id)).not.toContain(job.id);
    await expect(readdir(path.join(root, 'data/projects', projectId, 'exports', job.id))).rejects.toThrow();
  });

  it('reports failures without leaving half a video', async () => {
    const original = path.join(root, 'data/projects', projectId, 'media', second.id, 'original');
    const content = await readFile(original);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(original, content.subarray(0, 2000));
    const job = await startOk(documentOf([track('video', [clip(second, { start: 0, duration: 5 })])]));
    await exportsIdle();
    const failed = (await listExports()).find(({ id }) => id === job.id);
    expect(failed).toMatchObject({ status: 'failed', url: null, coverUrl: null, error: expect.stringContaining('Video oluşturulamadı') });
    expect(await readdir(path.join(root, 'data/projects', projectId, 'exports', job.id))).toEqual(['job.json']);
    await expectFailure(await call(exportFileRoute.GET, 'GET', { projectId, jobId: job.id }), 409, 'export_not_ready');
  });

  it('is refused when it cannot work', async () => {
    await expectFailure(await start(documentOf([track('video', [])])), 400, 'empty_timeline');
    const missing = clip({ ...photo, id: 'silinmismedya1' }, { start: 0 });
    await expectFailure(await start(documentOf([track('video', [missing])])), 409, 'media_missing');
    await expectFailure(await start(documentOf([track('video', [clip(photo, {})])]), 999), 400, 'invalid_request');

    const pending = await upload(projectId, Buffer.from('okunamaz'), 'bozuk.mp4');
    await preparationIdle();
    const broken = clip({ ...photo, id: pending.id }, { start: 0 });
    await expectFailure(await start(documentOf([track('video', [broken])])), 409, 'media_not_ready');
  });

  it('is marked as failed when a restart interrupted it', async () => {
    const folder = path.join(root, 'data/projects', projectId, 'exports/yarimkalanis1');
    await mkdir(path.join(folder, 'source'), { recursive: true });
    for (const name of ['video.partial.mp4', 'video.partial.mp4.sound.raw']) await writeFile(path.join(folder, name), 'yarım');
    const [finished] = await listExports();
    const { stage: _stage, progress: _progress, url: _url, ...stored } = finished!;
    await writeFile(path.join(folder, 'job.json'), JSON.stringify({ ...stored, id: 'yarimkalanis1', status: 'rendering', error: null }));
    const job = (await listExports()).find(({ id }) => id === 'yarimkalanis1');
    expect(job).toMatchObject({ status: 'failed', error: expect.stringContaining('yarıda kaldı') });
    expect(await readdir(folder)).toEqual(['job.json']);
  });
});
