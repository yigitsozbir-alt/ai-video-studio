import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as captionsRoute from '../../src/app/api/projects/[projectId]/captions/route.ts';
import { ANALYSIS_VERSION, type Listening } from '../../src/core/analysis.ts';
import type { MediaMap } from '../../src/core/asset.ts';
import type { CaptionReport } from '../../src/core/captions.ts';
import { captionCues } from '../../src/core/captions.ts';
import { createDocument, type ProjectDocument } from '../../src/core/document.ts';
import { addAsset, addCaptionLines, updateClip } from '../../src/core/timeline.ts';
import { mainTrack } from '../../src/core/tracks.ts';
import { analysisIdle, analysisProgress } from '../../src/server/analysis.ts';
import { updateAsset } from '../../src/server/asset-store.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { paths } from '../../src/server/paths.ts';
import { call, createProject, expectFailure, listMedia, upload } from '../support/api.ts';
import { line } from '../support/director.ts';
import { makeVideo, temporaryDirectory, tone } from '../support/media.ts';

/** Captions that somebody asks for in the editor. */

let root: string;
let remove: () => Promise<void>;
let video: Buffer;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('captions'));
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('MODEL_DIR', path.join(root, 'no-models'));
  // Nobody listens on this port.
  vi.stubEnv('MODEL_DOWNLOAD_URL', 'http://127.0.0.1:9/refused');
  video = await readFile(await makeVideo(path.join(root, 'talk.mp4'), { id: 1, frames: 180, sound: tone(300) }));
});
afterAll(async () => {
  await analysisIdle();
  await remove();
});
beforeEach(() => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => {
    errors.mockRestore();
    vi.stubEnv('SPEECH_MODEL', 'off');
  };
});

const ask = (projectId: string, document: unknown, change: { isRetry?: boolean } = {}) =>
  call(captionsRoute.POST, 'POST', { projectId }, { body: { document, ...change } });
const reportOf = async (response: Response): Promise<CaptionReport> => {
  expect(response.status).toBe(200);
  return ((await response.json()) as { captions: CaptionReport }).captions;
};

/** A project with a video that is on the timeline. */
async function talk(): Promise<{ projectId: string; assetId: string; document: ProjectDocument }> {
  const { id: projectId } = await createProject('Konuşma');
  await upload(projectId, video, 'talk.mp4');
  await preparationIdle();
  const [asset] = await listMedia(projectId);
  const media: MediaMap = { [asset!.id]: asset!.media! };
  return { projectId, assetId: asset!.id, document: addAsset(createDocument('Film'), asset!.id, media, { at: 0 })!.document };
}

/** What the speech models would have written down. */
async function hear(projectId: string, assetId: string, lines: Listening['lines']): Promise<void> {
  const heard: Listening = { version: ANALYSIS_VERSION, model: 'base', language: 'tr', events: [], lines };
  await writeFile(path.join(paths.asset(projectId, assetId), 'listening.json'), JSON.stringify(heard));
  await updateAsset(projectId, assetId, { heard: { version: ANALYSIS_VERSION, problem: null, model: 'base' } });
}

describe('captions for the timeline in the editor', () => {
  it('are written from what was heard, without changing the project', async () => {
    const { projectId, assetId, document } = await talk();
    await hear(projectId, assetId, [line(0.5, 'Merhaba herkese'), line(2, 'Belki de öyle', 0.3), line(5, 'Hoşça kalın')]);
    vi.stubEnv('SPEECH_MODEL', 'base');
    const report = await reportOf(await ask(projectId, document));
    if (!report.isReady) throw new Error('This was heard already');
    expect(report.lines.map(({ text }) => text)).toEqual(['Merhaba herkese', 'Belki de öyle', 'Hoşça kalın']);
    expect(report).toMatchObject({ unsure: [report.lines[1]!.id], heard: 3 });

    const captioned = addCaptionLines(document, report);
    expect(captionCues(captioned)[0]).toMatchObject({ from: 15, words: [{ text: 'Merhaba' }, { text: 'herkese' }] });
    expect(await reportOf(await ask(projectId, captioned))).toMatchObject({ isReady: true, lines: [], heard: 0 });
  });

  it('say why there is nothing to write down', async () => {
    const { projectId, document } = await talk();
    await expectFailure(await ask(projectId, document), 409, 'listening_off');
    vi.stubEnv('SPEECH_MODEL', 'base');
    await expectFailure(await ask(projectId, createDocument('Boş')), 409, 'nothing_to_hear');
    const silent = updateClip(document, mainTrack(document).clips[0]!.id, { muted: true });
    await expectFailure(await ask(projectId, silent), 409, 'nothing_to_hear');
    await expectFailure(await ask('yokboyleproje', document), 404, 'project_not_found');
    await expectFailure(await ask(projectId, { name: 'Bozuk' }), 400, 'invalid_request');
    // None of these made the computer listen.
    expect(analysisProgress(projectId)).toBeNull();
  });

  it('wait for the computer to listen, and tell what went wrong', async () => {
    const { projectId, document } = await talk();
    vi.stubEnv('SPEECH_MODEL', 'base');
    expect(await reportOf(await ask(projectId, document))).toMatchObject({ isReady: false, step: 'waiting', fraction: 0 });
    const outcome = async () => {
      for (;;) {
        const response = await ask(projectId, document);
        if (response.status !== 200) return expectFailure(response, 502, 'not_heard') as Promise<{ detail?: string }>;
        expect((await reportOf(response)).isReady).toBe(false);
        await sleep(100);
      }
    };
    expect(await outcome()).toMatchObject({ detail: expect.stringContaining('indirilemedi') });
    // The same answer comes at once, until somebody asks for another attempt.
    await analysisIdle();
    await expectFailure(await ask(projectId, document), 502, 'not_heard');
    expect(analysisProgress(projectId)).toBeNull();
    expect(await reportOf(await ask(projectId, document, { isRetry: true }))).toMatchObject({ isReady: false });
    await outcome();
  });
});
