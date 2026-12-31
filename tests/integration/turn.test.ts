import { once } from 'node:events';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as copyRoute from '../../src/app/api/projects/[projectId]/copy/route.ts';
import * as exportsRoute from '../../src/app/api/projects/[projectId]/exports/route.ts';
import * as fileRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/[file]/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as projectRoute from '../../src/app/api/projects/[projectId]/route.ts';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import type { Asset, QuarterTurns } from '../../src/core/asset.ts';
import type { ProjectDocument } from '../../src/core/document.ts';
import { isRunning, type ExportJob } from '../../src/core/export.ts';
import type { StoredProject } from '../../src/core/project.ts';
import { addAsset } from '../../src/core/timeline.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { editsIdle } from '../../src/server/edits.ts';
import { exportsIdle } from '../../src/server/exports.ts';
import { startFfmpeg, toolchains } from '../../src/server/ffmpeg.ts';
import { call, createProject, expectFailure, listMedia, upload } from '../support/api.ts';
import { Failure, FakeClaude, REFUSAL } from '../support/claude.ts';
import { finished, getProject, listEdits, projectWith, start, videoOf } from '../support/edits.ts';
import { simple } from '../support/film.ts';
import { ffmpegBundled, makeVideo, readFrames, temporaryDirectory, tone, wav } from '../support/media.ts';
import { lookAtBars } from '../support/orient.ts';

/** Files whose picture lies on its side: somebody turns them, or the AI notices it. */

let root: string;
let remove: () => Promise<void>;
let claude: FakeClaude;
/** The bars 1 and 2, as they should be. */
let upright: Buffer;
let second: Buffer;
/** The bars 1 the way that a phone stores them which does not notice how it is held: a quarter to the right. */
let sideways: Buffer;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('turn'));
  claude = await FakeClaude.start({ turn: () => [] });
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('RENDER_BROWSER_EXECUTABLE', installedHeadlessShell());
  for (const [name, value] of Object.entries(claude.env)) vi.stubEnv(name, value);
  const one = await makeVideo(path.join(root, 'one.mp4'), { id: 1, frames: 45, sound: tone(300, 0.3) });
  const two = await makeVideo(path.join(root, 'two.mp4'), { id: 2, frames: 45 });
  const lying = path.join(root, 'lying.mp4');
  await ffmpegBundled(['-i', one, '-vf', 'transpose=clock', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'copy', lying]);
  [upright, second, sideways] = await Promise.all([readFile(one), readFile(two), readFile(lying)]);
});
afterAll(async () => {
  await editsIdle();
  await exportsIdle();
  await preparationIdle();
  await claude.stop();
  await remove();
});
beforeEach(() => claude.forget());

const bars = (id: number, count: number, from = 0) => Array.from({ length: count }, (_, index) => `${id}:${from + index}`);
const folderOf = (projectId: string, assetId: string) => path.join(root, 'data/projects', projectId, 'media', assetId);

const turn = (projectId: string, assetId: string, quarters: number) => call(assetRoute.PATCH, 'PATCH', { projectId, assetId }, { body: { turn: quarters } });

/** Turns a file and waits until it can be used again. */
async function turned(projectId: string, assetId: string, quarters: QuarterTurns): Promise<Asset> {
  const response = await turn(projectId, assetId, quarters);
  expect(response.status).toBe(200);
  await preparationIdle();
  const asset = (await listMedia(projectId)).find(({ id }) => id === assetId)!;
  expect(asset).toMatchObject({ turn: quarters, status: 'ready', error: null });
  return asset;
}

/** Asks for an address of a file, the way a browser does. */
async function open(address: string): Promise<Response> {
  const url = new URL(address, 'http://studio.test');
  const [, , , projectId, , assetId, file] = url.pathname.split('/');
  const response = await call(fileRoute.GET, 'GET', { projectId: projectId!, assetId: assetId!, file: file! }, { query: url.search });
  expect(response.status).toBe(200);
  return response;
}

async function download(address: string): Promise<string> {
  const target = path.join(root, address.replaceAll(/[^\w.]/g, '-').replace(/^.*-media-(.*?)([^-]+\.\w+)(.*)$/, '$1$3-$2'));
  await writeFile(target, Buffer.from(await (await open(address)).arrayBuffer()));
  return target;
}

async function startExport(projectId: string, document: ProjectDocument): Promise<ExportJob> {
  const response = await call(exportsRoute.POST, 'POST', { projectId }, { body: { document, resolution: 720, quality: 'standard' } });
  expect(response.status).toBe(201);
  return ((await response.json()) as { export: ExportJob }).export;
}

/** Whether a browser keeps what it gets there without ever asking again. */
const isKept = async (address: string) => (await open(address)).headers.get('cache-control')!.includes('immutable');

describe('a file that somebody turns', () => {
  it('shows its picture turned, and itself stays as it is', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways });
    await preparationIdle();
    const [before] = await listMedia(projectId);
    expect(before).toMatchObject({ turn: 0, missingTurn: 0, media: { width: 360, height: 640, duration: 1.5, hasAudio: true } });
    expect(await isKept(before!.pictureUrl!)).toBe(true);

    const asset = await turned(projectId, before!.id, 3);
    expect(asset.media).toMatchObject({ width: 640, height: 360, duration: 1.5, hasAudio: true });
    // Browsers keep what they got, so there have to be new addresses. The old ones are not to be trusted any more.
    for (const name of ['pictureUrl', 'coverUrl'] as const) expect(asset[name]).not.toBe(before![name]);
    expect(asset.strip!.url).not.toBe(before!.strip!.url);
    expect([await isKept(before!.pictureUrl!), await isKept(asset.pictureUrl!)]).toEqual([false, true]);
    expect(await readFrames(await download(asset.pictureUrl!))).toEqual(bars(1, 45));
    expect((await readFile(path.join(folderOf(projectId, asset.id), 'original'))).equals(sideways)).toBe(true);

    // And all the way back.
    const back = await turned(projectId, asset.id, 0);
    expect(back).toEqual(before);
    expect(await readFrames(await download(back.pictureUrl!), { rotate: -90 })).toEqual(bars(1, 45));
  });

  it('ends up the way that was asked for last', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways });
    await preparationIdle();
    const [{ id }] = (await listMedia(projectId)) as [Asset];
    // Somebody presses the button until it looks right.
    const answers = [await turn(projectId, id, 1), await turn(projectId, id, 2), await turn(projectId, id, 3)];
    for (const [index, response] of answers.entries()) {
      expect(await response.json()).toMatchObject({ asset: { turn: index + 1, missingTurn: index + 1, status: 'processing', media: { width: 360 } } });
    }
    await preparationIdle();
    const [asset] = await listMedia(projectId);
    expect(asset).toMatchObject({ turn: 3, missingTurn: 0, status: 'ready', media: { width: 640, height: 360 } });
    expect(await readFrames(await download(asset!.pictureUrl!))).toEqual(bars(1, 45));

    // Back to what is there already, while the next one is being made: nothing has to be done.
    await turn(projectId, id, 0);
    expect(await (await turn(projectId, id, 3)).json()).toMatchObject({ asset: { turn: 3, missingTurn: 0, status: 'ready' } });
    await preparationIdle();
    expect(await readFrames(await download((await listMedia(projectId))[0]!.pictureUrl!))).toEqual(bars(1, 45));
  });

  it('disturbs nobody who is still watching it', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways });
    await preparationIdle();
    const [before] = (await listMedia(projectId)) as [Asset];
    const folders = async () => (await readdir(folderOf(projectId, before.id))).filter((name) => name.startsWith('prepar'));
    const [old] = await folders();
    const file = path.join(folderOf(projectId, before.id), old!, 'preview.mp4');
    const whole = await readFile(file);

    // A browser that has begun to load it, and an FFmpeg. Windows never replaces or deletes what that has open.
    const loading = (await open(before.pictureUrl!)).body!.getReader();
    const first = await loading.read();
    const [tools] = await toolchains();
    const { child, failure } = startFfmpeg(tools!, ['-stream_loop', '-1', '-i', file, '-c', 'copy', '-f', 'mpegts', 'pipe:1']);
    onTestFinished(async () => {
      child.kill('SIGKILL');
      await failure;
    });
    await once(child.stdout!, 'data');
    child.stdout!.pause();

    const started = performance.now();
    const asset = await turned(projectId, before.id, 3);
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(await readFrames(await download(asset.pictureUrl!))).toEqual(bars(1, 45));
    expect(await isKept(asset.pictureUrl!)).toBe(true);
    const chunks = [first.value!];
    for (let part = await loading.read(); !part.done; part = await loading.read()) chunks.push(part.value);
    expect(Buffer.concat(chunks).equals(whole)).toBe(true);

    // What nobody needs any more goes, at the latest with the next turn.
    child.kill('SIGKILL');
    await failure;
    await turned(projectId, before.id, 2);
    expect(await folders()).toHaveLength(1);
  });

  it('is of one piece when two people turn it at once', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways });
    await preparationIdle();
    const [{ id }] = (await listMedia(projectId)) as [Asset];
    for (const pair of [[1, 2], [3, 1], [2, 3], [1, 3]] as const) {
      await Promise.all(pair.map((quarters) => turn(projectId, id, quarters)));
      await preparationIdle();
      const [asset] = await listMedia(projectId);
      expect(asset).toMatchObject({ status: 'ready', missingTurn: 0 });
      expect(pair).toContain(asset!.turn);
      expect(asset!.media!.width > asset!.media!.height).toBe(asset!.turn % 2 === 1);
    }
  });

  it('stays as it is in copies of the project', async () => {
    const original = await createProject();
    const { id } = await upload(original.id, sideways);
    await preparationIdle();
    const copied = await call(copyRoute.POST, 'POST', { projectId: original.id }, { body: { document: original.document } });
    const { project: copy } = (await copied.json()) as { project: StoredProject };
    await turned(original.id, id, 3);

    const [untouched] = await listMedia(copy.id);
    expect(untouched).toMatchObject({ turn: 0, status: 'ready', media: { width: 360, height: 640 } });
    expect(await readFrames(await download(untouched!.pictureUrl!), { rotate: -90 })).toEqual(bars(1, 45));
    // A copy that is made now has it turned.
    const later = await call(copyRoute.POST, 'POST', { projectId: original.id }, { body: { document: original.document } });
    const [next] = await listMedia(((await later.json()) as { project: StoredProject }).project.id);
    expect(next).toMatchObject({ turn: 3, status: 'ready' });
    expect(await readFrames(await download(next!.pictureUrl!))).toEqual(bars(1, 45));
  });

  it('is measured and exported as it lies now', async () => {
    const { id: projectId, document: empty } = await createProject();
    const { id } = await upload(projectId, sideways);
    await preparationIdle();
    const measured = async () => (JSON.parse(await readFile(path.join(folderOf(projectId, id), 'asset.json'), 'utf8')) as { measured: { turn?: number } }).measured;
    expect((await measured()).turn ?? 0).toBe(0);

    const render = async (document: ProjectDocument) => {
      const { id: jobId } = await startExport(projectId, document);
      await exportsIdle();
      return jobId;
    };
    const mediaNow = async () => ({ [id]: (await listMedia(projectId))[0]!.media! });
    const { document } = addAsset(empty, id, await mediaNow(), { at: 0 })!;
    const { revision } = await getProject(projectId);
    expect((await call(projectRoute.PUT, 'PUT', { projectId }, { body: { document, baseRevision: revision } })).status).toBe(200);
    const first = await render(document);
    expect((await listEdits(projectId)).current.video).toMatchObject({ id: first, status: 'done' });

    await turned(projectId, id, 3);
    expect((await measured()).turn).toBe(3);
    // That video shows the file as it was before.
    expect((await listEdits(projectId)).current.video).toBeNull();
    const again = await render(document);
    const { current } = await listEdits(projectId);
    expect(current.video).toMatchObject({ id: again, status: 'done' });
    const file = await videoOf(projectId, { id: 'turned', video: current.video } as never, root);
    // The frame got its shape from the file as it was, so the wide picture lies across the middle of it.
    expect(document.settings.aspect).toBe('9:16');
    expect(await readFrames(file)).toEqual(bars(1, 45));

    await turned(projectId, id, 0);
    expect((await listEdits(projectId)).current.video).toMatchObject({ id: first });
  });

  it('is in a video the way it was when that was begun', async () => {
    const { id: projectId, document: empty } = await createProject();
    const { id } = await upload(projectId, sideways);
    await preparationIdle();
    const [{ media }] = (await listMedia(projectId)) as [Asset];
    const { document } = addAsset(empty, id, { [id]: media! }, { at: 0 })!;
    let job = await startExport(projectId, document);
    let turns = 0;
    while (isRunning(job)) {
      turns += 1;
      await turned(projectId, id, turns % 2 === 0 ? 1 : 3);
      const response = await call(exportsRoute.GET, 'GET', { projectId });
      job = ((await response.json()) as { exports: ExportJob[] }).exports[0]!;
    }
    expect(turns).toBeGreaterThan(0);
    expect(job).toMatchObject({ status: 'done', error: null });
    const file = await videoOf(projectId, { id: 'meanwhile', video: job } as never, root);
    expect(await readFrames(file, { rotate: -90 })).toEqual(bars(1, 45));
  });

  it('has to have a picture', async () => {
    const { id: projectId } = await createProject();
    const { id: sound } = await upload(projectId, wav(1, tone(440)), 'ses.wav');
    const { id: broken } = await upload(projectId, Buffer.from('no video'), 'bozuk.mp4');
    await preparationIdle();
    await expectFailure(await turn(projectId, sound, 1), 409, 'not_turnable');
    await expectFailure(await turn(projectId, broken, 1), 409, 'not_turnable');
    expect((await listMedia(projectId)).map(({ status, turn: quarters }) => [status, quarters])).toEqual([['ready', 0], ['failed', 0]]);
    await expectFailure(await turn(projectId, 'a'.repeat(16), 1), 404, 'asset_not_found');
    expect((await turn(projectId, sound, 4)).status).toBe(400);
  });
});

describe('footage that was recorded on its side', () => {
  it('is turned before the film is made', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways, 'two.mp4': second });
    claude.script = { ask: lookAtBars({ V1: 1, V2: 2 }), turn: simple };
    const edit = await finished(projectId, await start(projectId));
    expect(edit).toMatchObject({ status: 'done', error: null, warnings: [], result: { aspect: '16:9' } });
    const [first, other] = await listMedia(projectId);
    expect([first, other]).toMatchObject([
      { turn: 3, media: { width: 640, height: 360 } },
      { turn: 0, media: { width: 640, height: 360 } },
    ]);
    // It is told first, and what it asked for that is paid for as well.
    expect(edit.events[0]).toMatchObject({ kind: 'turned', assetIds: [first!.id] });
    expect(claude.questions.slice(0, 2).map(({ fields }) => fields[0])).toEqual(['recordings', 'sheets']);
    expect(edit.cost).toMatchObject({ requests: claude.requests });
    expect(await readFrames(await videoOf(projectId, edit, root))).toEqual(bars(1, 30));

    // Nobody has to look at it again.
    claude.forget();
    const next = await finished(projectId, await start(projectId));
    expect(next).toMatchObject({ status: 'done', error: null });
    expect(claude.questions.map(({ fields }) => fields[0])).not.toContain('recordings');
    expect(next.events.map(({ kind }) => kind)).not.toContain('turned');
  });

  it('stays as somebody turned it', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways, 'two.mp4': second });
    await preparationIdle();
    const [{ id }] = (await listMedia(projectId)) as [Asset];
    await turned(projectId, id, 1);
    claude.script = { ask: lookAtBars({ V1: 1, V2: 2 }), turn: simple };
    expect(await finished(projectId, await start(projectId))).toMatchObject({ status: 'done' });
    // Upside down, but on purpose. The other one is still looked at.
    expect(await listMedia(projectId)).toMatchObject([{ turn: 1 }, { turn: 0 }]);
    expect(claude.questions[0]).toMatchObject({ fields: ['recordings'], pictures: 1 });
  });

  it('stays as it is when somebody put it on the timeline', async () => {
    const { id: projectId, document, revision } = await createProject();
    const { id } = await upload(projectId, sideways);
    await preparationIdle();
    const [{ media }] = (await listMedia(projectId)) as [Asset];
    const { document: used } = addAsset(document, id, { [id]: media! }, { at: 0 })!;
    expect((await call(projectRoute.PUT, 'PUT', { projectId }, { body: { document: used, baseRevision: revision } })).status).toBe(200);
    claude.script = { ask: lookAtBars({ V1: 1 }), turn: simple };
    expect(await finished(projectId, await start(projectId))).toMatchObject({ status: 'done' });
    expect(claude.questions.map(({ fields }) => fields[0])).not.toContain('recordings');
    expect(await listMedia(projectId)).toMatchObject([{ turn: 0 }]);
  });

  it('is asked about again only when nobody could answer', async () => {
    const projectId = await projectWith({ 'lying.mp4': sideways });
    claude.script = {
      ask: ({ fields }) => {
        if (fields.includes('recordings')) throw new Failure(402, 'billing_error', 'Your credit balance is too low.');
        return undefined;
      },
      turn: simple,
    };
    const failed = await finished(projectId, await start(projectId));
    expect(failed).toMatchObject({
      ...{ status: 'failed', moment: { stage: 'preparing' } },
      error: { message: 'Claude hesabının bakiyesi yetmiyor ya da ödemesinde bir sorun var.', detail: 'Your credit balance is too low.' },
    });
    expect(await listMedia(projectId)).toMatchObject([{ turn: 0, status: 'ready' }]);

    // A model that does not want to look at it does not stop anything. It is looked at closely later on.
    claude.script = { ask: ({ fields }) => (fields.includes('recordings') ? REFUSAL : undefined), turn: simple };
    expect(await finished(projectId, await start(projectId))).toMatchObject({ status: 'done', error: null });
    expect(await listMedia(projectId)).toMatchObject([{ turn: 0 }]);
  });

  it('cannot be turned by hand while a film is made of it', async () => {
    const projectId = await projectWith({ 'one.mp4': upright });
    await preparationIdle();
    const [{ id }] = (await listMedia(projectId)) as [Asset];
    let answer: Response | null = null;
    claude.script = {
      turn: async (said) => {
        answer ??= await turn(projectId, id, 1);
        return simple(said);
      },
    };
    expect(await finished(projectId, await start(projectId))).toMatchObject({ status: 'done' });
    await expectFailure(answer!, 409, 'edit_running');
  });
});
