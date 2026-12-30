import { deleteAsset, retryAsset } from '@/server/assets';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/media/[assetId]'>;

/** Prepares a file again after it failed. */
export const POST = route(async (_request, { params }: Context) => {
  const { projectId, assetId } = await params;
  return Response.json({ asset: await retryAsset(projectId, assetId) });
});

export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId, assetId } = await params;
  await deleteAsset(projectId, assetId);
  return new Response(null, { status: 204 });
});
