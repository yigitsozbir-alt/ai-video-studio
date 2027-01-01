import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as claudeRoute from '../../src/app/api/claude/route.ts';
import * as editRoute from '../../src/app/api/projects/[projectId]/edits/[editId]/route.ts';
import * as retryRoute from '../../src/app/api/projects/[projectId]/edits/[editId]/retry/route.ts';
import * as editsRoute from '../../src/app/api/projects/[projectId]/edits/route.ts';
import * as exportFileRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/file/route.ts';
import * as exportsRoute from '../../src/app/api/projects/[projectId]/exports/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as restoreRoute from '../../src/app/api/projects/[projectId]/restore/route.ts';
import * as projectRoute from '../../src/app/api/projects/[projectId]/route.ts';
import * as projectsRoute from '../../src/app/api/projects/route.ts';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import { documentDuration } from '../../src/core/document.ts';
import type { AssetUses, EditJob } from '../../src/core/edit.ts';
import type { ExportJob } from '../../src/core/export.ts';
import { HOST } from '../../src/core/host.ts';
import { UNNAMED, type ProjectSummary, type StoredProject } from '../../src/core/project.ts';
import { removeAssetClips, trimClip } from '../../src/core/timeline.ts';
import { mainTrack } from '../../src/core/tracks.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { editsIdle } from '../../src/server/edits.ts';
import { exportsIdle } from '../../src/server/exports.ts';
import { resumeWork } from '../../src/server/resume.ts';
import { call, createProject, expectFailure, listMedia, upload } from '../support/api.ts';
import { Failure, FakeClaude, REFUSAL } from '../support/claude.ts';
import { ask, BRIEF, editIn, finished, getEdit, getProject, listEdits, projectWith, start, videoOf } from '../support/edits.ts';
import { compose, FINISH, simple, submit } from '../support/film.ts';
import { makeVideo, readFrames, readSound, temporaryDirectory, tone, toneLevel } from '../support/media.ts';

/** From a wish to an MP4, with everything real except for the model. */

let root: string;
let remove: () => Promise<void>;
let claude: FakeClaude;
let one: Buffer;
let two: Buffer;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('edits'));
  claude = await FakeClaude.start({ turn: () => [] });
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('RENDER_BROWSER_EXECUTABLE', installedHeadlessShell());
  for (const [name, value] of Object.entries(claude.env)) vi.stubEnv(name, value);
  const video = async (name: string, id: number, pitch: number) =>
    readFile(await makeVideo(path.join(root, name), { id, frames: 90, sound: tone(pitch, 0.3) }));
  [one, two] = await Promise.all([video('one.mp4', 1, 300), video('two.mp4', 2, 700)]);
});
afterAll(async () => {
  await editsIdle();
  await exportsIdle();
  await claude.stop();
  await remove();
});
beforeEach(() => claude.forget());

describe('a film', () => {
  let projectId: string;
  let first: EditJob;

  it('is made from a wish, without anybody touching the timeline', async () => {
    projectId = await projectWith({ 'one.mp4': one, 'two.mp4': two });
    const meanwhile: Array<[number, string]> = [];
    claude.script = {
      turn: async ({ number }) => {
        if (number === 1) {
          return [
            { tool: 'look_at_footage', input: { note: 'Çekimlere yakından bakıyorum.', views: [{ source: 'V1', from: 0, to: 3, pictures: 4 }] } },
            compose,
          ];
        }
        if (number === 2) return [submit()];
        if (number === 3) {
          // Nobody takes something away from under it.
          const [asset] = await listMedia(projectId);
          for (const response of [
            await ask(projectId),
            await call(assetRoute.DELETE, 'DELETE', { projectId, assetId: asset!.id }),
            await call(restoreRoute.POST, 'POST', { projectId }, { body: { edit: first.id } }),
          ]) {
            meanwhile.push([response.status, ((await response.json()) as { error: { code: string } }).error.code]);
          }
          const { projects } = (await (await call(projectsRoute.GET, 'GET', {})).json()) as { projects: ProjectSummary[] };
          expect(projects.find(({ id }) => id === projectId)!.isEditing).toBe(true);
          return [{ tool: 'look_at_edit', input: { note: 'Sonuca bakıyorum.', cuts: ['s2'] } }];
        }
        return [FINISH];
      },
    };
    // Right after the upload, so it also has to wait for the files.
    first = await start(projectId);
    expect(first).toMatchObject({ number: 1, isChange: false, brief: BRIEF, video: null });
    const edit = await finished(projectId, first);
    expect(edit.error).toBeNull();
    expect(edit).toMatchObject({ status: 'done', warnings: [] });
    expect(edit.stages).toEqual(['preparing', 'analysing', 'watching', 'directing', 'rendering'].filter((stage) => edit.stages.includes(stage)));
    expect(edit.stages).toEqual(expect.arrayContaining(['watching', 'directing', 'rendering']));
    expect(meanwhile).toEqual(Array(3).fill([409, 'edit_running']));

    // What it did, in the order in which it happened.
    const kinds = edit.events.map(({ kind }) => kind);
    expect(kinds).toEqual(['watched', 'watched', 'note', 'note', 'note', 'version', 'note', 'review']);
    expect(edit).toEqual({ ...(await getEdit(projectId, first.id)), stages: edit.stages });
    expect(edit.result).toMatchObject({ title: 'Çubukların dansı', summary: 'Çubuklar dans eder.', missing: null, aspect: '16:9', seconds: 3 });
    const assets = await listMedia(projectId);
    expect(edit.result!.shots).toEqual([
      { id: 's1', assetId: assets[0]!.id, from: 0.5, to: 1.5, start: 0, seconds: 1, why: 'Açılış.' },
      { id: 's2', assetId: assets[1]!.id, from: 1, to: 2, start: 1, seconds: 1, why: 'Vuruşa oturur.' },
      { id: 's3', assetId: assets[0]!.id, from: 2, to: 3, start: 2, seconds: 1, why: 'Kapanış.' },
    ]);
    const drafts = edit.result!.shots.map(({ assetId, from, to, seconds }) => ({ assetId, from, to, seconds }));
    expect(edit.events[5]).toMatchObject({ kind: 'version', seconds: 3, shots: drafts });
    expect(edit.cost).toMatchObject({ requests: claude.requests, output: claude.requests * 50 });
    expect(edit.cost!.dollars).toBeGreaterThan(0);

    // The sounds it made belong to the project now.
    expect(assets.slice(2).map(({ name, made, status }) => [name, made, status])).toEqual([
      ['Müzik: Sakin', 'music', 'ready'],
      ['Efekt: Çan', 'effect', 'ready'],
    ]);
    const project = await getProject(projectId);
    expect(project).toMatchObject({ editId: first.id, document: { name: 'Çubukların dansı' } });
    expect(documentDuration(project.document)).toBe(90);
    const current = { editId: first.id, isByHand: false, isEmpty: false, seconds: 3, shots: drafts, video: edit.video };
    expect((await listEdits(projectId)).current).toEqual(current);
  });

  it('comes as an MP4 with the pictures, the music and the sounds of the plan', async () => {
    const edit = await getEdit(projectId, first.id);
    expect(edit.video).toMatchObject({ status: 'done', width: 1920, height: 1080, fps: 30, name: 'Çubukların dansı' });
    const file = await videoOf(projectId, edit, root);
    const range = (id: number, from: number, count: number) => Array.from({ length: count }, (_, index) => `${id}:${from + index}`);
    expect(await readFrames(file)).toEqual([...range(1, 15, 30), ...range(2, 30, 30), ...range(1, 60, 30)]);
    const sound = await readSound(file);
    const level = (pitch: number, from: number, to: number) => toneLevel(sound, pitch, from, to);
    // The flute plays all the time, the first shot is heard and the second one is silent.
    for (const second of [0.2, 1.2, 2.2]) expect(level(440, second, second + 0.6)).toBeGreaterThan(0.02);
    expect(level(300, 0.2, 0.8)).toBeGreaterThan(0.02);
    expect(level(700, 1.2, 1.8)).toBeLessThan(0.003);
    // The bell strikes with the second shot.
    expect(level(1318.5, 1, 1.4)).toBeGreaterThan(0.02);
    expect(level(1318.5, 1, 1.4)).toBeGreaterThan(level(1318.5, 0.5, 0.95) * 5);
  });

  it('is changed with words, and what somebody did by hand stays', async () => {
    const { document, revision } = await getProject(projectId);
    const media = Object.fromEntries((await listMedia(projectId)).map(({ id, media: info }) => [id, info!]));
    const changed = trimClip(document, mainTrack(document).clips.at(-1)!.id, 'end', 81, media);
    const saved = await call(projectRoute.PUT, 'PUT', { projectId }, { body: { document: { ...changed, name: 'Benim filmim' }, baseRevision: revision } });
    expect(saved.status).toBe(200);
    // The video of the edit does not show it, until somebody renders the timeline once more.
    const byHand = (await listEdits(projectId)).current;
    expect(byHand).toMatchObject({ editId: first.id, isByHand: true, isEmpty: false, seconds: 3, video: null });
    expect(byHand.shots.map(({ seconds }) => seconds)).toEqual([1, 1, 0.7, 0.3]);
    const body = { document: changed, resolution: 720, quality: 'standard' };
    const { export: video } = (await (await call(exportsRoute.POST, 'POST', { projectId }, { body })).json()) as { export: ExportJob };
    expect((await listEdits(projectId)).current.video).toMatchObject({ id: video.id, status: expect.stringMatching(/queued|rendering/) as string });
    await exportsIdle();
    expect((await listEdits(projectId)).current.video).toMatchObject({ id: video.id, status: 'done' });

    let opening = '';
    claude.script = {
      turn: ({ number, text }) => {
        if (number > 1) return [FINISH];
        opening = text;
        const changes = [{ action: 'set', id: 's1', fields: { out: 1.2 } }, { action: 'remove', ids: ['end'] }];
        return [{ tool: 'change_plan', input: { note: 'Başını kısaltıyorum.', changes } }];
      },
    };
    const second = await finished(projectId, await start(projectId, { request: 'Başı daha kısa olsun.', isChange: true }));
    expect(second).toMatchObject({ status: 'done', number: 2, isChange: true, warnings: [], error: null });
    // The footage was watched before, so nobody has to look at it again.
    expect(claude.questions.map(({ fields }) => fields[0])).toEqual(['impression']);
    expect(opening).toMatch(/Kısa ve sakin bir film olsun\./);
    expect(opening).toMatch(/M1 "Sakin": 2 bars of 4\/4/);
    expect(opening).toMatch(/Afterwards the person corrected it by hand: they changed or added s3\./);
    expect(opening).toMatch(/The screen is empty at the end \(end\), only because something else goes on after the last shot\. If that was hardly meant, take end out\. /);
    expect(opening).toMatch(/<request>\nBaşı daha kısa olsun\.\n<\/request>/);

    const project = await getProject(projectId);
    // The second shot lasts until the next beat but one, which it reaches sooner now.
    expect(mainTrack(project.document).clips.map(({ duration }) => duration)).toEqual([21, 24, 21]);
    expect(documentDuration(project.document)).toBe(66);
    // A name that somebody chose stays, and the timeline that they changed is kept.
    expect(project.document.name).toBe('Benim filmim');
    const { edits, kept, current } = await listEdits(projectId);
    expect(edits.map(({ number }) => number)).toEqual([2, 1]);
    expect(current).toMatchObject({ editId: second.id, isByHand: false, video: { id: second.video!.id } });
    expect(kept).toEqual([{ id: expect.any(String) as string, at: expect.any(String) as string, editId: first.id, seconds: 3 }]);
    // The same piece of music goes on playing. It is not added once more.
    expect((await listMedia(projectId)).filter(({ made }) => made)).toHaveLength(2);
    expect(await readFrames(await videoOf(projectId, second, root))).toHaveLength(66);
  });

  it('gives way to an earlier version and comes back', async () => {
    const restore = async (body: object) => {
      const response = await call(restoreRoute.POST, 'POST', { projectId }, { body });
      expect(response.status).toBe(200);
      return ((await response.json()) as { project: StoredProject }).project;
    };
    const { edits, kept } = await listEdits(projectId);
    const byHand = await restore({ kept: kept[0]!.id });
    expect(mainTrack(byHand.document).clips.map(({ duration }) => duration)).toEqual([30, 30, 21]);
    expect((await listEdits(projectId)).current).toMatchObject({ editId: first.id, isByHand: true, video: { height: 720 } });

    const original = await restore({ edit: edits[1]!.id });
    expect(documentDuration(original.document)).toBe(90);
    expect((await listEdits(projectId)).current).toMatchObject({ editId: first.id, isByHand: false, video: { id: edits[1]!.video!.id } });
    // Everything that was on the timeline can be had again, so nothing is kept twice.
    expect((await listEdits(projectId)).kept).toEqual(kept);
    await expectFailure(await call(restoreRoute.POST, 'POST', { projectId }, { body: { edit: 'a'.repeat(16) } }), 404, 'version_not_found');
    expect((await call(restoreRoute.POST, 'POST', { projectId }, { body: { edit: edits[0]!.id, kept: kept[0]!.id } })).status).toBe(400);
  });

  it('is named before somebody deletes a file that it plays', async () => {
    const usesOf = async (assetId: string) =>
      ((await (await call(assetRoute.GET, 'GET', { projectId, assetId })).json()) as { uses: AssetUses }).uses;
    await upload(projectId, two, 'spare.mp4');
    const media = await listMedia(projectId);
    const [first, second, spare] = ['one.mp4', 'two.mp4', 'spare.mp4'].map((name) => media.find((asset) => asset.name === name)!.id);
    const { document, revision } = await getProject(projectId);
    const saved = await call(projectRoute.PUT, 'PUT', { projectId }, { body: { document: removeAssetClips(document, second!), baseRevision: revision } });
    expect(saved.status).toBe(200);

    expect(await usesOf(first!)).toEqual({ timeline: true, versions: [1, 2], kept: 1 });
    expect(await usesOf(second!)).toEqual({ timeline: false, versions: [1, 2], kept: 1 });
    expect(await usesOf(spare!)).toEqual({ timeline: false, versions: [], kept: 0 });
    expect((await call(assetRoute.DELETE, 'DELETE', { projectId, assetId: spare! })).status).toBe(204);
    await expectFailure(await call(assetRoute.GET, 'GET', { projectId, assetId: spare! }), 404, 'asset_not_found');
  });

  it('is rendered after a restart without paying for it again', async () => {
    const edits = path.join(root, 'data/projects', projectId, 'edits');
    const record = JSON.parse(await readFile(path.join(edits, first.id, 'edit.json'), 'utf8')) as object;
    const interrupted = async (id: string, change: object) => {
      await cp(path.join(edits, first.id), path.join(edits, id), { recursive: true });
      await writeFile(path.join(edits, id, 'edit.json'), JSON.stringify({ ...record, id, status: 'working', exportId: null, ...change }));
    };
    await interrupted('aaaaaaaaaaaaaaaa', { number: 3, attempts: 1 });
    await interrupted('bbbbbbbbbbbbbbbb', { number: 4, attempts: 3 });
    await resumeWork();
    const [resumed, givenUp] = await Promise.all(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'].map((id) => finished(projectId, { id })));
    expect(resumed).toMatchObject({ status: 'done', video: { status: 'done' } });
    expect(givenUp).toMatchObject({ status: 'failed', error: { message: 'Sunucu birkaç kez yeniden başladığı için yarıda kaldı.' } });
    expect(claude.requests).toBe(0);
  });

  it('goes away together with its project, also while it is being made', async () => {
    let isDirecting = () => {};
    const directing = new Promise<void>((resolve) => (isDirecting = resolve));
    claude.script = {
      turn: async () => {
        isDirecting();
        await sleep(20_000);
        return [FINISH];
      },
    };
    await start(projectId);
    await directing;
    expect((await call(projectRoute.DELETE, 'DELETE', { projectId })).status).toBe(204);
    expect(await readdir(path.join(root, 'data/projects'))).not.toContain(projectId);
    await expectFailure(await call(editsRoute.GET, 'GET', { projectId }), 404, 'project_not_found');
  });
});

describe('when something is wrong', () => {
  it('says so before any work is done', async () => {
    const { id: projectId } = await createProject();
    await expectFailure(await ask(projectId), 400, 'no_footage');
    await upload(projectId, one, 'one.mp4');
    expect((await ask(projectId, { request: '  ' })).status).toBe(400);
    HOST.mostFootage = 0;
    expect((await expectFailure(await ask(projectId), 400, 'too_much_footage')).message).toMatch(/en fazla 0 dosya kullanılabilir, burada 1 dosya var/);
    HOST.mostFootage = Number.POSITIVE_INFINITY;
    expect(await (await call(claudeRoute.GET, 'GET', {})).json()).toEqual({ problem: null });

    vi.stubEnv('ANTHROPIC_API_KEY', 'wrong');
    const { problem } = (await (await call(claudeRoute.GET, 'GET', {})).json()) as { problem: { message: string; detail: string } };
    expect(problem).toEqual({ message: expect.stringMatching(/^Claude girişi geçersiz\./), detail: 'Invalid API key.' });
    expect(await expectFailure(await ask(projectId), 503, 'claude_unavailable')).toMatchObject({ message: problem.message, detail: problem.detail });
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect((await expectFailure(await ask(projectId), 503, 'claude_unavailable')).message).toMatch(/ANTHROPIC_API_KEY ayarını/);
    vi.stubEnv('ANTHROPIC_API_KEY', claude.env.ANTHROPIC_API_KEY!);
    vi.stubEnv('AI_MODEL', 'claude-of-tomorrow');
    expect((await expectFailure(await ask(projectId), 503, 'claude_unavailable')).message).toBe('Bu Claude hesabı “claude-of-tomorrow” modelini kullanamıyor.');
    vi.stubEnv('AI_MODEL', undefined);
    expect((await listEdits(projectId)).edits).toEqual([]);
  });

  it('stops with the reason, and goes on from there', async () => {
    const projectId = await projectWith({ 'one.mp4': one }, 'Tatil');
    claude.script = {
      turn: () => {
        throw new Failure(402, 'billing_error', 'Your credit balance is too low.');
      },
    };
    const failed = await finished(projectId, await start(projectId));
    expect(failed).toMatchObject({
      ...{ status: 'failed', moment: { stage: 'directing' }, result: null, video: null },
      error: { message: 'Claude hesabının bakiyesi yetmiyor ya da ödemesinde bir sorun var.', detail: 'Your credit balance is too low.' },
    });
    // It asked which way is up, what can be seen, and the director.
    expect(failed.cost).toMatchObject({ requests: 2 });

    // Now the film is made, but it cannot be drawn.
    const browser = process.env.RENDER_BROWSER_EXECUTABLE;
    claude.script = {
      turn: (turn) => {
        if (turn.number === 2) vi.stubEnv('RENDER_BROWSER_EXECUTABLE', '/nowhere/chrome');
        return simple(turn);
      },
    };
    const again = async () => {
      const response = await call(retryRoute.POST, 'POST', { projectId, editId: failed.id });
      expect(response.status).toBe(202);
      return finished(projectId, await editIn(response));
    };
    const undrawn = await again();
    expect(undrawn).toMatchObject({ status: 'failed', moment: { stage: 'rendering' }, result: { title: 'Yalın' }, video: null });
    expect(undrawn.error!.message).toMatch(/Chrome başlatılamadı/);

    vi.stubEnv('RENDER_BROWSER_EXECUTABLE', browser);
    claude.forget();
    const done = await again();
    expect(done).toMatchObject({ status: 'done', error: null, result: { title: 'Yalın' }, video: { status: 'done', name: 'Tatil' } });
    expect(claude.requests).toBe(0);
    // The direction of the video, a look at it, two answers of the director and a review.
    expect(done.cost).toMatchObject({ requests: 5 });
    expect(await readFrames(await videoOf(projectId, done, root))).toHaveLength(30);
  });

  it('makes the film without what cannot be used', async () => {
    const projectId = await projectWith({ 'one.mp4': one, 'broken.mp4': Buffer.from('no video'), 'two.mp4': two });
    let opening = '';
    claude.script = {
      ask: ({ text }) => (text.includes('file "two.mp4"') ? REFUSAL : undefined),
      turn: (turn) => {
        if (turn.number === 1) opening = turn.text;
        return simple(turn);
      },
    };
    const edit = await finished(projectId, await start(projectId));
    expect(edit).toMatchObject({ status: 'done', error: null });
    expect(edit.warnings).toHaveLength(2);
    expect(edit.warnings[0]).toMatch(/^“broken\.mp4” kullanılamadı\. \p{Lu}.*\.$/u);
    expect(edit.warnings[1]).toBe('“two.mp4” kullanılmadı, çünkü Claude bu içerik üzerinde çalışmayı reddetti.');
    expect(opening).toMatch(/one\.mp4/);
    expect(opening).not.toMatch(/two\.mp4|broken\.mp4/);

    claude.script = { ask: () => REFUSAL, turn: simple };
    const refused = await projectWith({ 'one.mp4': one });
    expect(await finished(refused, await start(refused))).toMatchObject({
      status: 'failed',
      error: { message: 'Claude bu çekimlerin hiçbiri üzerinde çalışmayı kabul etmedi.' },
    });
    const broken = await projectWith({ 'broken.mp4': Buffer.from('no video') });
    // Nobody knows yet that the file is broken.
    const hopeless = await ask(broken);
    if (hopeless.status === 202) {
      expect(await finished(broken, await editIn(hopeless))).toMatchObject({ status: 'failed', error: { message: expect.stringMatching(/kalmadı\.$/) as string } });
    } else await expectFailure(hopeless, 400, 'no_footage');
    await preparationIdle();
    await expectFailure(await ask(broken), 400, 'no_footage');
  });

  it('can be stopped, and leaves nothing behind', async () => {
    const projectId = await projectWith({ 'one.mp4': one });
    let isDirecting = () => {};
    const directing = new Promise<void>((resolve) => (isDirecting = resolve));
    claude.script = {
      turn: async () => {
        isDirecting();
        await sleep(20_000);
        return [FINISH];
      },
    };
    const { id: editId } = await start(projectId);
    await directing;
    const before = Date.now();
    expect((await call(editRoute.DELETE, 'DELETE', { projectId, editId })).status).toBe(204);
    expect(Date.now() - before).toBeLessThan(9000);
    const current = { editId: null, isByHand: false, isEmpty: true, seconds: 0, shots: [], video: null };
    expect(await listEdits(projectId)).toEqual({ name: UNNAMED, edits: [], kept: [], current });
    expect(await readdir(path.join(root, 'data/projects', projectId, 'edits'))).toEqual([]);
    await expectFailure(await call(editRoute.GET, 'GET', { projectId, editId }), 404, 'edit_not_found');

    claude.script = { turn: simple };
    const edit = await finished(projectId, await start(projectId));
    expect(edit).toMatchObject({ status: 'done', number: 1 });
    // Deleting a finished one takes its video along, and leaves the timeline.
    expect((await call(editRoute.DELETE, 'DELETE', { projectId, editId: edit.id })).status).toBe(204);
    expect((await call(exportFileRoute.GET, 'GET', { projectId, jobId: edit.video!.id })).status).toBe(404);
    expect(documentDuration((await getProject(projectId)).document)).toBe(30);
  });
});
