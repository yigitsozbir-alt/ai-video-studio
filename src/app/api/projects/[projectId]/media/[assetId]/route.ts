import { z } from 'zod';
import { deleteAsset, retryAsset, turnAsset } from '@/server/assets';
import { refuseWhileEditing, usesOf } from '@/server/edits';
import { sessionOf } from '@/server/google/account';
import { readBody, route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/media/[assetId]'>;

const changeSchema = z.object({ turn: z.literal([0, 1, 2, 3]) });

/** Where the file plays. */
export const GET = route(async (_request, { params }: Context) => {
  const { projectId, assetId } = await params;
  return Response.json({ uses: await usesOf(projectId, assetId) });
});

export const PATCH = route(async (request, { params }: Context) => {
  const { projectId, assetId } = await params;
  const { turn } = await readBody(request, changeSchema);
  refuseWhileEditing(projectId);
  return Response.json({ asset: await turnAsset(projectId, assetId, turn) });
});

/** Prepares or transfers a file again after it failed. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId, assetId } = await params;
  return Response.json({ asset: await retryAsset(projectId, assetId, sessionOf(request)) });
});

export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId, assetId } = await params;
  refuseWhileEditing(projectId);
  await deleteAsset(projectId, assetId);
  return new Response(null, { status: 204 });
});
