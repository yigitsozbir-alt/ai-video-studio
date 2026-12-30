import { deleteAsset, retryAsset } from '@/server/assets';
import { refuseWhileEditing } from '@/server/edits';
import { sessionOf } from '@/server/google/account';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/media/[assetId]'>;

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
