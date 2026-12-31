import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect } from 'vitest';
import * as editRoute from '../../src/app/api/projects/[projectId]/edits/[editId]/route.ts';
import * as editsRoute from '../../src/app/api/projects/[projectId]/edits/route.ts';
import * as exportFileRoute from '../../src/app/api/projects/[projectId]/exports/[jobId]/file/route.ts';
import * as projectRoute from '../../src/app/api/projects/[projectId]/route.ts';
import { stampOf, type EditEvent, type EditJob, type EditList, type EditUpdate } from '../../src/core/edit.ts';
import { UNNAMED, type StoredProject } from '../../src/core/project.ts';
import { call, createProject, upload } from './api.ts';

/** Asks for films and waits for them, the way the page does. */

export const BRIEF = { request: 'Kısa ve sakin bir film olsun.', aspect: null, seconds: null, captions: null, music: null };

export const ask = (projectId: string, change: Partial<typeof BRIEF> & { isChange?: boolean } = {}) =>
  call(editsRoute.POST, 'POST', { projectId }, { body: { ...BRIEF, isChange: false, ...change } });

export const editIn = async (response: Response) => ((await response.json()) as { edit: EditJob }).edit;

export async function start(...[projectId, change]: Parameters<typeof ask>): Promise<EditJob> {
  const response = await ask(projectId, change);
  expect(response.status).toBe(202);
  return editIn(response);
}

async function followEdit(projectId: string, editId: string, known?: string): Promise<EditUpdate> {
  const query = known === undefined ? '' : `?${new URLSearchParams({ known })}`;
  return ((await (await call(editRoute.GET, 'GET', { projectId, editId }, { query })).json()) as { edit: EditUpdate }).edit;
}
export const getEdit = (projectId: string, editId: string) => followEdit(projectId, editId) as Promise<EditJob>;
export const listEdits = async (projectId: string) => (await (await call(editsRoute.GET, 'GET', { projectId })).json()) as EditList;
export const getProject = async (projectId: string) =>
  ((await (await call(projectRoute.GET, 'GET', { projectId })).json()) as { project: StoredProject }).project;

/** Watches an edit the way the page does. */
export async function finished(projectId: string, { id: editId }: Pick<EditJob, 'id'>): Promise<EditJob & { stages: string[] }> {
  const stages: string[] = [];
  let events: EditEvent[] = [];
  for (;;) {
    const update = await followEdit(projectId, editId, stampOf(events));
    if (update.events) expect(stampOf(update.events)).not.toBe(stampOf(events));
    events = update.events ?? events;
    const edit = { ...update, events };
    const stage = edit.moment?.stage;
    if (stage && edit.status === 'working' && stages.at(-1) !== stage) stages.push(stage);
    if (edit.status === 'done' || edit.status === 'failed') return { ...edit, stages };
    // Often enough to ask for the next thing the moment that this one is over.
    await sleep(5);
  }
}

/** Downloads the video of a finished edit into a folder. */
export async function videoOf(projectId: string, { id, video }: EditJob, directory: string): Promise<string> {
  const response = await call(exportFileRoute.GET, 'GET', { projectId, jobId: video!.id });
  expect(response.status).toBe(200);
  const file = path.join(directory, `${id}.mp4`);
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

export async function projectWith(files: Record<string, Buffer>, name: string = UNNAMED): Promise<string> {
  const { id } = await createProject(name);
  for (const [file, content] of Object.entries(files)) await upload(id, content, file);
  return id;
}
