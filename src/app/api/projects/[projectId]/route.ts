import { z } from 'zod';
import { documentSchema } from '@/core/document';
import { createId } from '@/core/ids';
import { MOST_UNANSWERED } from '@/core/project';
import { cancelPreparation, listAssets } from '@/server/assets';
import { cancelEdits, isEditing } from '@/server/edits';
import { cancelExports } from '@/server/exports';
import { readBody, route } from '@/server/http';
import { deleteProject, getProject, renameProject, saveProject } from '@/server/projects';

type Context = RouteContext<'/api/projects/[projectId]'>;

export const GET = route(async (_request, { params }: Context) => {
  const { projectId } = await params;
  const project = await getProject(projectId);
  return Response.json({ project, assets: await listAssets(projectId), isEditing: isEditing(projectId) });
});

const renameSchema = z.object({ name: documentSchema.shape.name });

export const PATCH = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { name } = await readBody(request, renameSchema);
  return Response.json({ project: await renameProject(projectId, name) });
});

const saveSchema = z.object({
  document: documentSchema,
  baseRevision: z.number().int().min(1),
  saveId: z.string().min(1).max(64).default(() => createId()),
  after: z.array(z.string().max(64)).max(MOST_UNANSWERED).default([]),
});

export const PUT = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { revision, updatedAt } = await saveProject(projectId, await readBody(request, saveSchema));
  return Response.json({ revision, updatedAt });
});

export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId } = await params;
  await getProject(projectId);
  // The AI starts other work, so it has to stop first.
  await cancelEdits(projectId);
  await Promise.all([cancelPreparation(projectId), cancelExports(projectId)]);
  await deleteProject(projectId);
  return new Response(null, { status: 204 });
});
