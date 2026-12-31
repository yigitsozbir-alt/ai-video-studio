import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as copyRoute from '../../src/app/api/projects/[projectId]/copy/route.ts';
import { hasModel } from '../../src/analysis/models.ts';
import type { Analysis, Listening } from '../../src/core/analysis.ts';
import { createDocument } from '../../src/core/document.ts';
import { analysisFinished, analysisProgress, retryAnalysis } from '../../src/server/analysis.ts';
import { listStoredAssets } from '../../src/server/asset-store.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { paths } from '../../src/server/paths.ts';
import { sharp } from '../../src/server/sharp.ts';
import type * as WorkerProcess from '../../src/server/worker-process.ts';
import { runInProcess } from '../../src/server/worker-process.ts';
import { call, createProject, listMedia, upload } from '../support/api.ts';
import { ffmpegBundled, makeVideo, temporaryDirectory, tone, wav } from '../support/media.ts';

const WORKER_PROCESS = '../../src/server/worker-process.ts';
vi.mock('../../src/server/worker-process.ts', { spy: true });

let root: string;
let remove: () => Promise<void>;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('analysis'));
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
});
afterAll(() => remove());

const read = async <T>(projectId: string, assetId: string, name: string): Promise<T> =>
  JSON.parse(await readFile(path.join(paths.asset(projectId, assetId), name), 'utf8')) as T;

/** Drums at a steady tempo: a low hit on every beat and a click in between. */
const drums = (bpm: number) => (seconds: number) => {
  const beat = 60 / bpm;
  const since = seconds % beat;
  const sinceHalf = (seconds + beat / 2) % beat;
  const isFirst = Math.floor(seconds / beat) % 4 === 0;
  return (
    (isFirst ? 0.9 : 0.55) * Math.exp(-since * 18) * Math.sin(2 * Math.PI * 70 * since) +
    0.2 * Math.exp(-sinceHalf * 90) * Math.sin(2 * Math.PI * 3800 * sinceHalf)
  );
};

describe('measuring', () => {
  it('finds cuts, movement, loud moments and beats in what was uploaded', async () => {
    const project = await createProject('Ölçüm');
    // Two still pictures joined into one video, with a bang in the second half.
    const pictures = await Promise.all([1, 2].map(async (seed) => {
      const file = path.join(root, `scene${seed}.png`);
      const blobs = Buffer.from(Array.from({ length: 16 * 9 }, (_, index) => ((index + 3) ** 3 * seed * 7919) % 251));
      await sharp(blobs, { raw: { width: 16, height: 9, channels: 1 } }).resize(640, 360).toFile(file);
      return file;
    }));
    const [joined, bang] = [path.join(root, 'joined.mp4'), path.join(root, 'bang.wav')];
    await writeFile(bang, wav(4, (at) => (at > 3 && at < 3.1 ? 0.9 : 0.004) * Math.sin(2 * Math.PI * 500 * at)));
    await ffmpegBundled([
      ...pictures.flatMap((picture) => ['-loop', '1', '-framerate', '30', '-t', '2', '-i', picture]),
      ...['-i', bang, '-filter_complex', '[0:v][1:v]concat=n=2:v=1,format=yuv420p[v]', '-map', '[v]', '-map', '2:a', joined],
    ]);
    await upload(project.id, await readFile(joined), 'joined.mp4');
    await upload(project.id, wav(16, drums(126)), 'drums.wav');
    await preparationIdle();

    const [video, music] = await listStoredAssets(project.id);
    expect(video).toMatchObject({ measured: { problem: null } });
    expect(video!.heard).toBeUndefined();
    const analysis = await read<Analysis>(project.id, video!.id, 'analysis.json');
    expect(analysis.picture!.cuts).toHaveLength(1);
    expect(analysis.picture!.cuts[0]).toBeCloseTo(2, 1);
    expect(Math.max(...analysis.picture!.action)).toBeLessThan(1);
    expect(analysis.sound!.peaks[0]!.at).toBeCloseTo(3, 1);
    expect(analysis.music).toBeNull();

    const { music: beats } = await read<Analysis>(project.id, music!.id, 'analysis.json');
    expect(beats!.tempo).toBeCloseTo(126, 0);
    expect(beats!.confidence).toBeGreaterThan(0.6);
    const errors = beats!.beats.map((at) => Math.abs(at / (60 / 126) - Math.round(at / (60 / 126))) * (60 / 126));
    expect(Math.max(...errors)).toBeLessThan(0.03);
    expect(beats!.beats.length).toBeGreaterThan(30);
    expect(analysisProgress(project.id)).toBeNull();
    // Nothing temporary stays behind.
    const files = await readdir(paths.asset(project.id, video!.id));
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('shares the results with a copy of the project', async () => {
    const project = await createProject('Asıl');
    const file = await makeVideo(path.join(root, 'copy.mp4'), { id: 4, frames: 30, sound: tone(440) });
    const { id } = await upload(project.id, await readFile(file), 'copy.mp4');
    await preparationIdle();
    const response = await call(copyRoute.POST, 'POST', { projectId: project.id }, { body: { document: createDocument('Kopya') } });
    const { project: copy } = (await response.json()) as { project: { id: string } };
    expect(await read<Analysis>(copy.id, id, 'analysis.json')).toEqual(await read<Analysis>(project.id, id, 'analysis.json'));
    await listMedia(copy.id);
    expect(analysisProgress(copy.id)).toBeNull();
  });

  it('stops when the media is deleted and finishes the rest', async () => {
    const project = await createProject('Silinen');
    const file = await makeVideo(path.join(root, 'gone.mp4'), { id: 5, frames: 90, sound: tone(440) });
    const [gone, kept] = [
      await upload(project.id, await readFile(file), 'gone.mp4'),
      await upload(project.id, await readFile(file), 'kept.mp4'),
    ];
    await vi.waitFor(async () => expect((await listMedia(project.id)).every(({ status }) => status === 'ready')).toBe(true), 20_000);
    const response = await call(assetRoute.DELETE, 'DELETE', { projectId: project.id, assetId: gone.id });
    expect(response.status).toBe(204);
    await preparationIdle();
    const assets = await listStoredAssets(project.id);
    expect(assets.map(({ id, measured }) => [id, measured?.problem])).toEqual([[kept.id, null]]);
    expect(await readdir(paths.media(project.id))).toEqual([kept.id]);
  });
});

describe('a video that somebody turns and turns back before its analysis has begun', () => {
  it('is analysed all the same, and nothing is wrong with it', async () => {
    const project = await createProject('Dönen');
    const file = await makeVideo(path.join(root, 'turning.mp4'), { id: 6, frames: 30, sound: tone(440) });
    const { runInProcess: run } = await vi.importActual<typeof WorkerProcess>(WORKER_PROCESS);
    const jobs: unknown[] = [];
    vi.mocked(runInProcess).mockImplementation(async (name, job, options) => {
      jobs.push(job);
      if (jobs.length === 1) {
        // The process looks for the files that it was told, and they are gone by then.
        for (const turn of [1, 0]) {
          await call(assetRoute.PATCH, 'PATCH', { projectId: project.id, assetId: id }, { body: { turn } });
          await vi.waitFor(async () => expect(await listMedia(project.id)).toMatchObject([{ turn, status: 'ready' }]), 20_000);
        }
      }
      return run(name, job, options);
    });
    onTestFinished(() => void vi.mocked(runInProcess).mockReset());
    const { id } = await upload(project.id, await readFile(file), 'turning.mp4');
    await preparationIdle();
    expect(jobs).toHaveLength(2);
    expect(await listStoredAssets(project.id)).toMatchObject([{ turn: 0, measured: { problem: null, turn: 0 } }]);
    expect((await read<Analysis>(project.id, id, 'analysis.json')).picture).not.toBeNull();
  });
});

describe('listening', () => {
  const finished = (projectId: string) => {
    const stages = new Set<string>();
    return analysisFinished(projectId, {
      signal: AbortSignal.timeout(50_000),
      onProgress: ({ stage }) => stages.add(stage),
    }).then(() => stages);
  };
  const speech = () => readFile('tests/fixtures/speech.mp3');
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => {
      errors.mockRestore();
      vi.stubEnv('SPEECH_MODEL', 'off');
    };
  });

  it('goes on without a transcript when the models cannot be fetched, and tries again when asked', async () => {
    const project = await createProject('Model yok');
    vi.stubEnv('MODEL_DIR', path.join(root, 'no-models'));
    // Nobody listens on this port.
    vi.stubEnv('MODEL_DOWNLOAD_URL', 'http://127.0.0.1:9/refused');
    await upload(project.id, await speech(), 'konuşma.mp3');
    await preparationIdle();
    vi.stubEnv('SPEECH_MODEL', 'base');
    await finished(project.id);
    const [asset] = await listStoredAssets(project.id);
    expect(asset!.measured!.problem).toBeNull();
    expect(asset!.heard!.problem).toContain('indirilemedi');
    // Asking for the list again does not start another attempt.
    await listMedia(project.id);
    expect(analysisProgress(project.id)).toBeNull();
    vi.stubEnv('SPEECH_MODEL', 'off');
    await retryAnalysis(project.id);
    await preparationIdle();
    expect((await listStoredAssets(project.id))[0]!.heard).toBeUndefined();
  }, 60_000);

  it('survives a model that brings the process down', async () => {
    const project = await createProject('Bozuk model');
    const models = path.join(root, 'broken-models');
    await mkdir(path.join(models, 'events'), { recursive: true });
    await writeFile(path.join(models, 'events', 'model.onnx'), 'this is not a model');
    await writeFile(path.join(models, 'events', 'labels.csv'), 'index,mid,display_name\n');
    vi.stubEnv('MODEL_DIR', models);
    await upload(project.id, await speech(), 'bir.mp3');
    await upload(project.id, await speech(), 'iki.mp3');
    await preparationIdle();
    vi.stubEnv('SPEECH_MODEL', 'base');
    await finished(project.id);
    const assets = await listStoredAssets(project.id);
    expect(assets.map(({ measured }) => measured!.problem)).toEqual([null, null]);
    expect(assets.every(({ heard }) => heard!.problem!.includes('beklenmeyen'))).toBe(true);
    expect(errors).toHaveBeenCalled();
  });
});

/** Folder with the real models, which are too large to fetch for every test run. Whoever names one wants the test to run. */
const realModels = path.resolve(process.env.TEST_MODEL_DIR ?? 'data/models');
const transcriber = (['turbo', 'small', 'base'] as const).map(async (name) => ((await hasModel(realModels, `whisper-${name}`)) ? name : null));
const available = (await Promise.all(transcriber)).find((name) => name !== null);
const isReady = available !== undefined && (await hasModel(realModels, 'words')) && (await hasModel(realModels, 'events'));

describe.runIf(isReady || process.env.TEST_MODEL_DIR)('real speech recognition', () => {
  it('writes down what is said and when', async () => {
    expect(isReady, `there are models in ${realModels}`).toBe(true);
    vi.stubEnv('MODEL_DIR', realModels);
    vi.stubEnv('SPEECH_MODEL', available!);
    const project = await createProject('Konuşma');
    const { id } = await upload(project.id, await readFile('tests/fixtures/speech.mp3'), 'speech.mp3');
    await preparationIdle();
    vi.stubEnv('SPEECH_MODEL', 'off');

    const { language, lines, events } = await read<Listening>(project.id, id, 'listening.json');
    expect(language).toBe('en');
    expect(events.map(({ name }) => name)).toContain('Speech');
    const words = lines.flatMap((line) => line.words);
    const text = words.map((word) => word.text.toLowerCase().replace(/[^a-z]/g, '')).join(' ');
    expect(text).toMatch(/^printing in the only sense with which we are at present concerned differs from most if not from all/);
    // Measured by hand in the recording, to a tenth of a second.
    const starts = Object.fromEntries(words.map((word) => [word.text.toLowerCase().replace(/[^a-z]/g, ''), word.start]));
    expect(Math.abs(starts['printing']! - 0.05)).toBeLessThan(0.2);
    expect(words.every((word, index) => word.end > word.start && (index === 0 || word.start >= words[index - 1]!.end))).toBe(true);
    const [asset] = await listMedia(project.id);
    expect(asset!.speech!.length).toBeGreaterThan(0);
  }, 180_000);
});
