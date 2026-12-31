import { expect } from 'vitest';
import * as mediaRoute from '../../src/app/api/projects/[projectId]/media/route.ts';
import * as projectsRoute from '../../src/app/api/projects/route.ts';
import * as uploadRoute from '../../src/app/api/uploads/[uploadId]/route.ts';
import * as uploadsRoute from '../../src/app/api/uploads/route.ts';
import type { Asset } from '../../src/core/asset.ts';
import type { StoredProject } from '../../src/core/project.ts';
import type { UploadState } from '../../src/server/uploads.ts';

/** Calls route handlers the way Next.js does, without a running server. */

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;

interface CallOptions {
  body?: unknown;
  raw?: Uint8Array;
  headers?: Record<string, string>;
  query?: string;
}

export async function call(
  handler: unknown,
  method: string,
  params: Record<string, string>,
  { body, raw, headers, query = '' }: CallOptions = {},
): Promise<Response> {
  const request = new Request(`http://studio.test/api${query}`, {
    method,
    headers,
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
  });
  return (handler as Handler)(request, { params: Promise.resolve(params as never) });
}

interface Failure {
  error: { code: string; message: string; offset?: number; project?: StoredProject };
}

/** Checks the error and that its message is a sentence made for people. */
export async function expectFailure(response: Response, status: number, code: string): Promise<Failure['error']> {
  const { error } = (await response.json()) as Failure;
  expect([response.status, error.code]).toEqual([status, code]);
  expect(error.message).toMatch(/\p{L}.*\.$/u);
  return error;
}

export async function createProject(name = 'Deneme'): Promise<StoredProject> {
  const response = await call(projectsRoute.POST, 'POST', {}, { body: { name } });
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: StoredProject }).project;
}

export async function startUpload(projectId: string, size: number, name = 'çekim.mp4', chosenAt?: number): Promise<string> {
  const response = await call(uploadsRoute.POST, 'POST', {}, { body: { projectId, name, size, chosenAt } });
  expect(response.status).toBe(201);
  return (await uploadOf(response)).id;
}

export function send(uploadId: string, offset: number, raw: Uint8Array): Promise<Response> {
  return call(uploadRoute.PATCH, 'PATCH', { uploadId }, { raw, headers: { 'Upload-Offset': String(offset) } });
}

export async function uploadOf(response: Response): Promise<UploadState> {
  return ((await response.json()) as { upload: UploadState }).upload;
}

export async function upload(projectId: string, content: Buffer, name?: string): Promise<Asset> {
  const response = await send(await startUpload(projectId, content.length, name), 0, content);
  expect(response.status).toBe(200);
  return (await uploadOf(response)).asset!;
}

export async function listMedia(projectId: string): Promise<Asset[]> {
  const response = await call(mediaRoute.GET, 'GET', { projectId });
  expect(response.status).toBe(200);
  return ((await response.json()) as { assets: Asset[] }).assets;
}
