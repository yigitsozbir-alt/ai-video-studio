import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as editRoute from '../../src/app/api/projects/[projectId]/edits/[editId]/route.ts';
import * as editsRoute from '../../src/app/api/projects/[projectId]/edits/route.ts';
import * as coverRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/cover/route.ts';
import * as exportRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/route.ts';
import * as exportsRoute from '../../src/app/api/projects/[projectId]/exports/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as projectRoute from '../../src/app/api/projects/[projectId]/route.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { editsIdle } from '../../src/server/edits.ts';
import { listDirectory } from '../../src/server/files.ts';
import { call, expectFailure, listMedia, upload } from '../support/api.ts';
import { FakeClaude } from '../support/claude.ts';
import { listEdits, projectWith, start } from '../support/edits.ts';
import { FINISH } from '../support/film.ts';
import { makeVideo, temporaryDirectory, tone } from '../support/media.ts';

/** Open pages keep asking how things are while somebody deletes one of them. */

let root: string;
let clean: () => Promise<void>;
let claude: FakeClaude;
let file: string;
let video: Buffer;

beforeAll(async () => {
  ({ directory: root, remove: clean } = await temporaryDirectory('deleting'));
  claude = await FakeClaude.start({ turn: () => [] });
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  for (const [name, value] of Object.entries(claude.env)) vi.stubEnv(name, value);
  file = await makeVideo(path.join(root, 'one.mp4'), { id: 1, frames: 60, sound: tone(300, 0.3) });
  video = await readFile(file);
});
afterAll(async () => {
  await editsIdle();
  await claude.stop();
  await clean();
});
beforeEach(() => claude.forget());

const folderOf = (projectId: string, ...names: string[]) => path.join(root, 'data/projects', projectId, ...names);

/** Asks for all of it from six pages, before, during and after the task. */
async function whilePagesAsk<T>(asks: ReadonlyArray<() => Promise<unknown>>, task: () => Promise<T>): Promise<T> {
  let isOver = false;
  const pages = Array.from({ length: 6 }, async () => {
    while (!isOver) {
      for (const ask of asks) await ask();
      await sleep(Math.random() * 30);
    }
  });
  try {
    await sleep(50);
    const result = await task();
    await sleep(50);
    return result;
  } finally {
    isOver = true;
    await Promise.all(pages);
  }
}

/** Starts a film and waits until the AI is thinking about it. */
async function startThinking(projectId: string): Promise<string> {
  let isThinking = () => {};
  const thinking = new Promise<void>((resolve) => (isThinking = resolve));
  claude.script = {
    turn: async () => {
      isThinking();
      await sleep(20_000);
      return [FINISH];
    },
  };
  const { id } = await start(projectId);
  await thinking;
  claude.forget();
  return id;
}

describe('while pages keep asking', () => {
  it('a film that is stopped does not start again', async () => {
    const projectId = await projectWith({ 'one.mp4': video });
    await preparationIdle();
    for (let round = 0; round < 6; round += 1) {
      const editId = await startThinking(projectId);
      const response = await whilePagesAsk([() => listEdits(projectId)], () => call(editRoute.DELETE, 'DELETE', { projectId, editId }));
      expect(response.status).toBe(204);
      expect((await listEdits(projectId)).edits).toEqual([]);
      expect(await listDirectory(folderOf(projectId, 'edits'))).toEqual([]);
    }
    await sleep(500);
    // Every request costs money.
    expect(claude.requests).toBe(0);
  });

  it('a project goes away with everything that is being made in it', async () => {
    for (let round = 0; round < 6; round += 1) {
      const projectId = await projectWith({ 'one.mp4': video });
      await startThinking(projectId);
      const asks = [
        () => call(editsRoute.GET, 'GET', { projectId }),
        () => call(projectRoute.GET, 'GET', { projectId }),
        () => call(exportsRoute.GET, 'GET', { projectId }),
      ];
      const response = await whilePagesAsk(asks, () => call(projectRoute.DELETE, 'DELETE', { projectId }));
      expect(response.status).toBe(204);
      await expectFailure(await call(projectRoute.GET, 'GET', { projectId }), 404, 'project_not_found');
      expect(await listDirectory(folderOf(''))).not.toContain(projectId);
    }
    await sleep(500);
    expect(claude.requests).toBe(0);
  });

  it('a file goes away while it is being prepared', async () => {
    const projectId = await projectWith({});
    for (let round = 0; round < 6; round += 1) {
      const { id: assetId } = await upload(projectId, video);
      await sleep(round * 30);
      const response = await whilePagesAsk([() => listMedia(projectId)], () => call(assetRoute.DELETE, 'DELETE', { projectId, assetId }));
      expect(response.status).toBe(204);
      expect(await listMedia(projectId)).toEqual([]);
    }
    await preparationIdle();
    expect(await listDirectory(folderOf(projectId, 'media'))).toEqual([]);
  });

  it('a video goes away while its cover is being made', async () => {
    const projectId = await projectWith({});
    for (let round = 0; round < 12; round += 1) {
      const jobId = `cccccccccccccc${String(round).padStart(2, '0')}`;
      const job = {
        ...{ id: jobId, name: 'Deneme', status: 'done', error: null, createdAt: new Date().toISOString() },
        ...{ resolution: 720, quality: 'standard', width: 160, height: 90, fps: 30, duration: 2, size: video.length },
      };
      await mkdir(folderOf(projectId, 'exports', jobId), { recursive: true });
      await cp(file, folderOf(projectId, 'exports', jobId, 'video.mp4'));
      await writeFile(folderOf(projectId, 'exports', jobId, 'job.json'), JSON.stringify(job));
      const cover = call(coverRoute.GET, 'GET', { projectId, jobId });
      await sleep(round * 25);
      const response = await call(exportRoute.DELETE, 'DELETE', { projectId, jobId });
      expect(response.status).toBe(204);
      // It was ready just before, or it is gone. Neither is a fault of the server.
      expect([200, 404]).toContain((await cover).status);
    }
    expect(await listDirectory(folderOf(projectId, 'exports'))).toEqual([]);
  });
});
