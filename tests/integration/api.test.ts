import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as copyRoute from '../../src/app/api/projects/[projectId]/copy/route.ts';
import * as fileRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/[file]/route.ts';
import * as assetRoute from '../../src/app/api/projects/[projectId]/media/[assetId]/route.ts';
import * as mediaRoute from '../../src/app/api/projects/[projectId]/media/route.ts';
import * as projectRoute from '../../src/app/api/projects/[projectId]/route.ts';
import * as projectsRoute from '../../src/app/api/projects/route.ts';
import * as uploadRoute from '../../src/app/api/uploads/[uploadId]/route.ts';
import * as uploadsRoute from '../../src/app/api/uploads/route.ts';
import type { Asset, MediaMap } from '../../src/core/asset.ts';
import type { ProjectDocument } from '../../src/core/document.ts';
import { addAsset } from '../../src/core/timeline.ts';
import { preparationIdle } from '../../src/server/assets.ts';
import { parseRange } from '../../src/server/file-response.ts';
import type { StoredProject } from '../../src/server/projects.ts';
import type { UploadState } from '../../src/server/uploads.ts';
import { makeVideo, readFrames, temporaryDirectory, tone } from '../support/media.ts';

let root: string;
let remove: () => Promise<void>;
let video: Buffer;

beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('api'));
  vi.stubEnv('DATA_DIR', path.join(root, 'data'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  video = await readFile(await makeVideo(path.join(root, 'clip.mp4'), { id: 5, frames: 30, sound: tone(440) }));
});
afterAll(async () => {
  await preparationIdle();
  await remove();
});

/* ------------------------------------------------------------------ */
/* Calling route handlers the way Next.js does                          */
/* ------------------------------------------------------------------ */

// The params differ per route; every handler takes a request and a promise of params.
type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;

interface CallOptions {
  body?: unknown;
  raw?: Uint8Array;
  headers?: Record<string, string>;
}

async function call(handler: unknown, method: string, params: Record<string, string>, options: CallOptions = {}) {
  const request = new Request('http://studio.test/api', {
    method,
    headers: options.headers,
    body: options.raw ? new Uint8Array(options.raw) : options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return (handler as Handler)(request, { params: Promise.resolve(params as never) });
}

interface Failure {
  error: { code: string; message: string; offset?: number; project?: StoredProject };
}

async function expectFailure(response: Response, status: number, code: string): Promise<Failure['error']> {
  const { error } = (await response.json()) as Failure;
  expect([response.status, error.code]).toEqual([status, code]);
  expect(error.message).toMatch(/\p{L}.*\.$/u);
  return error;
}

async function createProject(name = 'Deneme'): Promise<StoredProject> {
  const response = await call(projectsRoute.POST, 'POST', {}, { body: { name } });
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: StoredProject }).project;
}

const save = (projectId: string, document: ProjectDocument, baseRevision: number) =>
  call(projectRoute.PUT, 'PUT', { projectId }, { body: { document, baseRevision } });

async function startUpload(projectId: string, size: number, name = 'çekim.mp4'): Promise<string> {
  const response = await call(uploadsRoute.POST, 'POST', {}, { body: { projectId, name, size } });
  expect(response.status).toBe(201);
  return ((await response.json()) as { upload: UploadState }).upload.id;
}

const send = (uploadId: string, offset: number, raw: Uint8Array) =>
  call(uploadRoute.PATCH, 'PATCH', { uploadId }, { raw, headers: { 'Upload-Offset': String(offset) } });

const uploadOf = async (response: Response) => ((await response.json()) as { upload: UploadState }).upload;

async function upload(projectId: string, content: Buffer, name?: string): Promise<Asset> {
  const response = await send(await startUpload(projectId, content.length, name), 0, content);
  expect(response.status).toBe(200);
  return (await uploadOf(response)).asset!;
}

async function listMedia(projectId: string): Promise<Asset[]> {
  const response = await call(mediaRoute.GET, 'GET', { projectId });
  expect(response.status).toBe(200);
  return ((await response.json()) as { assets: Asset[] }).assets;
}

const getFile = (projectId: string, assetId: string, file: string, headers?: Record<string, string>) =>
  call(fileRoute.GET, 'GET', { projectId, assetId, file }, { headers });

/* ------------------------------------------------------------------ */

describe('projects', () => {
  it('are created, listed, opened and deleted', async () => {
    const project = await createProject('  Tatil  ');
    expect(project).toMatchObject({ revision: 1, document: { name: 'Tatil' } });

    const list = (await (await call(projectsRoute.GET, 'GET', {})).json()) as { projects: unknown[] };
    expect(list.projects).toContainEqual({
      id: project.id,
      name: 'Tatil',
      updatedAt: project.updatedAt,
      duration: 0,
      aspect: '16:9',
      coverAssetId: null,
    });

    const opened = await call(projectRoute.GET, 'GET', { projectId: project.id });
    expect(await opened.json()).toEqual({ project, assets: [] });

    expect((await call(projectRoute.DELETE, 'DELETE', { projectId: project.id })).status).toBe(204);
    await expectFailure(await call(projectRoute.GET, 'GET', { projectId: project.id }), 404, 'project_not_found');
    await expectFailure(await call(projectRoute.DELETE, 'DELETE', { projectId: project.id }), 404, 'project_not_found');
  });

  it('refuse to overwrite a newer version', async () => {
    const project = await createProject();
    const rename = (name: string) => ({ ...project.document, name });

    const first = await save(project.id, rename('Bilgisayar'), 1);
    expect(await first.json()).toMatchObject({ revision: 2 });
    const conflict = await expectFailure(await save(project.id, rename('Telefon'), 1), 409, 'project_conflict');
    expect(conflict.project).toMatchObject({ revision: 2, document: { name: 'Bilgisayar' } });

    // Once it has seen the newer version, the other device can save again.
    expect((await save(project.id, rename('Telefon'), conflict.project!.revision)).status).toBe(200);
  });

  it('let only one of several simultaneous saves win', async () => {
    const project = await createProject();
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, index) => save(project.id, { ...project.document, name: `Sürüm ${index}` }, 1)),
    );
    expect(responses.map((response) => response.status).toSorted()).toEqual([200, ...Array(7).fill(409)]);
  });

  it('do not come back when saved after being deleted elsewhere', async () => {
    const project = await createProject();
    await call(projectRoute.DELETE, 'DELETE', { projectId: project.id });
    await expectFailure(await save(project.id, project.document, 1), 404, 'project_not_found');
  });

  it('reject broken documents', async () => {
    const { id, document } = await createProject();
    await expectFailure(await save(id, { ...document, tracks: [] }, 1), 400, 'invalid_request');
    await expectFailure(await call(projectsRoute.POST, 'POST', {}, { body: { name: '   ' } }), 400, 'invalid_request');
    await expectFailure(await call(projectsRoute.POST, 'POST', {}), 400, 'invalid_json');
  });

  it('cannot be used to reach other folders', async () => {
    for (const projectId of ['..', '../../etc', 'x', 'ABCDEFGH1234', '%2e%2e%2fuploads']) {
      await expectFailure(await call(projectRoute.GET, 'GET', { projectId }), 404, 'not_found');
      await expectFailure(await call(projectRoute.DELETE, 'DELETE', { projectId }), 404, 'not_found');
    }
  });
});

describe('requests from other websites', () => {
  const create = (headers: Record<string, string>) =>
    call(projectsRoute.POST, 'POST', {}, { body: { name: 'Yabancı' }, headers: { host: 'studio.test', ...headers } });

  it('are refused', async () => {
    await expectFailure(await create({ 'sec-fetch-site': 'cross-site' }), 403, 'foreign_origin');
    await expectFailure(await create({ 'sec-fetch-site': 'same-site' }), 403, 'foreign_origin');
    await expectFailure(await create({ origin: 'https://baska.test' }), 403, 'foreign_origin');
    await expectFailure(await create({ origin: 'null' }), 403, 'foreign_origin');
  });

  it('do not affect the app itself', async () => {
    expect((await create({ 'sec-fetch-site': 'same-origin' })).status).toBe(201);
    expect((await create({ origin: 'http://studio.test' })).status).toBe(201);
  });
});

describe('uploads', () => {
  it('turn a chunked file into media that is ready to edit', async () => {
    const { id: projectId } = await createProject();
    const uploadId = await startUpload(projectId, video.length, '../klasör\\tatil çekimi.mp4');
    const half = Math.floor(video.length / 2);
    expect(await uploadOf(await send(uploadId, 0, video.subarray(0, half)))).toMatchObject({ offset: half, asset: null });
    const { asset } = await uploadOf(await send(uploadId, half, video.subarray(half)));
    expect(asset).toMatchObject({ name: 'tatil çekimi.mp4', kind: 'video', status: 'processing', size: video.length });

    await preparationIdle();
    const [ready] = await listMedia(projectId);
    expect(ready).toMatchObject({
      id: asset!.id,
      status: 'ready',
      progress: 1,
      media: { duration: 1, width: 640, height: 360, fps: 30, hasAudio: true },
    });

    // The stored file is the uploaded one, byte for byte, and every address works.
    const stored = await readFile(path.join(root, 'data/projects', projectId, 'media', ready!.id, 'original'));
    expect(stored.equals(video)).toBe(true);
    for (const url of [ready!.pictureUrl, ready!.audioUrl, ready!.strip!.url, ready!.waveform!.url]) {
      const [, , , project, , assetId, file] = url!.split('/');
      const response = await getFile(project!, assetId!, file!);
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBe(Number(response.headers.get('content-length')));
    }
  });

  it('continue where a dropped connection stopped', async () => {
    const { id: projectId } = await createProject();
    const uploadId = await startUpload(projectId, video.length);
    // The connection breaks in the middle of a chunk: part of it has arrived.
    const broken = new Request('http://studio.test/api', {
      method: 'PATCH',
      headers: { 'Upload-Offset': '0' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(video.subarray(0, 1000)));
        },
        pull(controller) {
          controller.error(new Error('connection lost'));
        },
      }),
      duplex: 'half',
    } as RequestInit);
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    await uploadRoute.PATCH(broken, { params: Promise.resolve({ uploadId }) });

    const { offset } = await uploadOf(await call(uploadRoute.GET, 'GET', { uploadId }));
    expect(offset).toBe(1000);
    const error = await expectFailure(await send(uploadId, 0, video), 409, 'offset_mismatch');
    expect(error.offset).toBe(1000);

    const { asset } = await uploadOf(await send(uploadId, offset, video.subarray(offset)));
    const stored = await readFile(path.join(root, 'data/projects', projectId, 'media', asset!.id, 'original'));
    expect(stored.equals(video)).toBe(true);
  });

  it('add the file once even if the last answer is lost', async () => {
    const { id: projectId } = await createProject();
    const uploadId = await startUpload(projectId, video.length);
    const first = await uploadOf(await send(uploadId, 0, video));
    const again = await uploadOf(await send(uploadId, 0, video));
    const asked = await uploadOf(await call(uploadRoute.GET, 'GET', { uploadId }));
    expect([again.asset!.id, asked.asset!.id]).toEqual([first.asset!.id, first.asset!.id]);
    expect(await listMedia(projectId)).toHaveLength(1);
  });

  it('refuse what cannot work', async () => {
    const { id: projectId } = await createProject();
    const start = (size: number, project = projectId) =>
      call(uploadsRoute.POST, 'POST', {}, { body: { projectId: project, name: 'a.mp4', size } });
    await expectFailure(await start(0), 400, 'empty_file');
    await expectFailure(await start(5 * 1024 ** 3), 413, 'file_too_large');
    await expectFailure(await start(10, 'yokboyleproje1'.replace(/[^a-z0-9]/g, '')), 404, 'project_not_found');

    const uploadId = await startUpload(projectId, 10);
    await expectFailure(await send(uploadId, 0, Buffer.alloc(11)), 400, 'too_many_bytes');
    await expectFailure(await call(uploadRoute.PATCH, 'PATCH', { uploadId }, { raw: Buffer.alloc(1) }), 400, 'missing_offset');
    expect((await call(uploadRoute.DELETE, 'DELETE', { uploadId })).status).toBe(204);
    await expectFailure(await call(uploadRoute.GET, 'GET', { uploadId }), 404, 'upload_not_found');
  });
});

describe('media', () => {
  it('reports files that cannot be read and can try again', async () => {
    const { id: projectId } = await createProject();
    const { id: assetId } = await upload(projectId, Buffer.from('bu bir video değil'));
    await preparationIdle();
    expect(await listMedia(projectId)).toMatchObject([{ status: 'failed', error: expect.stringContaining('açılamadı') }]);

    const retried = await call(assetRoute.POST, 'POST', { projectId, assetId });
    expect(await retried.json()).toMatchObject({ asset: { status: 'processing', error: null } });
    await preparationIdle();
    expect(await listMedia(projectId)).toMatchObject([{ status: 'failed' }]);

    expect((await call(assetRoute.DELETE, 'DELETE', { projectId, assetId })).status).toBe(204);
    expect(await listMedia(projectId)).toEqual([]);
  });

  it('resumes work that a restart interrupted', async () => {
    const { id: projectId } = await createProject();
    const { id } = await upload(projectId, video);
    await preparationIdle();
    // What the disk looks like when the server stops while preparing.
    const file = path.join(root, 'data/projects', projectId, 'media', id, 'asset.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as object;
    await writeFile(file, JSON.stringify({ ...stored, status: 'processing', prepared: null }));

    expect(await listMedia(projectId)).toMatchObject([{ status: 'processing' }]);
    await preparationIdle();
    expect(await listMedia(projectId)).toMatchObject([{ status: 'ready' }]);
  });

  it('is served in ranges and never as the original', async () => {
    const { id: projectId } = await createProject();
    const { id } = await upload(projectId, video);
    await preparationIdle();
    const whole = Buffer.from(await (await getFile(projectId, id, 'preview.mp4')).arrayBuffer());

    const part = await getFile(projectId, id, 'preview.mp4', { range: 'bytes=100-299' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 100-299/${whole.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(whole.subarray(100, 300))).toBe(true);

    const beyond = await getFile(projectId, id, 'preview.mp4', { range: `bytes=${whole.length}-` });
    expect([beyond.status, beyond.headers.get('content-range')]).toEqual([416, `bytes */${whole.length}`]);

    const etag = part.headers.get('etag')!;
    expect((await getFile(projectId, id, 'preview.mp4', { 'if-none-match': etag })).status).toBe(304);
    expect((await getFile(projectId, id, 'preview.mp4', { range: 'bytes=0-9', 'if-range': '"old"' })).status).toBe(200);

    for (const name of ['original', 'asset.json', '../asset.json', 'constructor']) {
      await expectFailure(await getFile(projectId, id, name), 404, 'not_found');
    }
  });

  it('stops being prepared when its project is deleted', async () => {
    const { id: projectId } = await createProject();
    await upload(projectId, video);
    expect((await call(projectRoute.DELETE, 'DELETE', { projectId })).status).toBe(204);
    await preparationIdle();
    await expect(readFile(path.join(root, 'data/projects', projectId, 'project.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('copying a project', () => {
  const copy = async (projectId: string, document: ProjectDocument) => {
    const response = await call(copyRoute.POST, 'POST', { projectId }, { body: { document } });
    expect(response.status).toBe(201);
    return ((await response.json()) as { project: StoredProject }).project;
  };

  it('keeps clips and media working after the original is gone', async () => {
    const original = await createProject();
    const asset = await upload(original.id, video);
    await preparationIdle();
    const media: MediaMap = { [asset.id]: (await listMedia(original.id))[0]!.media! };
    const { document } = addAsset(original.document, asset.id, media, { at: 0 })!;

    const copied = await copy(original.id, { ...document, name: 'Kopya' });
    expect(copied).toMatchObject({ revision: 1, document: { name: 'Kopya', tracks: document.tracks } });
    await call(projectRoute.DELETE, 'DELETE', { projectId: original.id });

    expect(await listMedia(copied.id)).toMatchObject([{ id: asset.id, status: 'ready' }]);
    const preview = path.join(root, 'copied-preview.mp4');
    await writeFile(preview, Buffer.from(await (await getFile(copied.id, asset.id, 'preview.mp4')).arrayBuffer()));
    expect(await readFrames(preview)).toHaveLength(30);
  });

  it('does not share files that are still being written', async () => {
    const original = await createProject();
    const { id } = await upload(original.id, video);
    await preparationIdle();
    const folder = (projectId: string) => path.join(root, 'data/projects', projectId, 'media', id);
    const stored = JSON.parse(await readFile(path.join(folder(original.id), 'asset.json'), 'utf8')) as object;
    await writeFile(
      path.join(folder(original.id), 'asset.json'),
      JSON.stringify({ ...stored, status: 'processing', prepared: null }),
    );

    const copied = await copy(original.id, original.document);
    expect((await readdir(folder(copied.id))).toSorted()).toEqual(['asset.json', 'original']);
    await Promise.all([listMedia(original.id), listMedia(copied.id)]);
    await preparationIdle();
    expect(await listMedia(original.id)).toMatchObject([{ status: 'ready' }]);
    expect(await listMedia(copied.id)).toMatchObject([{ status: 'ready' }]);
  });
});

describe('stray files in the data folder', () => {
  it('do not hide the projects', async () => {
    const { id } = await createProject('Sağlam');
    const broken = path.join(root, 'data/projects/bozukproje01');
    await mkdir(broken, { recursive: true });
    await writeFile(path.join(broken, 'project.json'), '{ yarım');
    const list = (await (await call(projectsRoute.GET, 'GET', {})).json()) as { projects: Array<{ id: string }> };
    expect(list.projects.map((project) => project.id)).toContain(id);
  });
});

describe('parseRange', () => {
  it.each([
    [null, undefined],
    ['bytes=0-', { start: 0, end: 99 }],
    ['bytes=10-19', { start: 10, end: 19 }],
    ['bytes=90-500', { start: 90, end: 99 }],
    ['bytes=-10', { start: 90, end: 99 }],
    ['bytes=-500', { start: 0, end: 99 }],
    ['bytes=100-', null],
    ['bytes=-0', null],
    ['bytes=20-10', undefined],
    ['bytes=0-1,5-6', undefined],
    ['items=0-1', undefined],
  ])('%s of 100 bytes', (header, expected) => {
    expect(parseRange(header, 100)).toEqual(expected);
  });
});
