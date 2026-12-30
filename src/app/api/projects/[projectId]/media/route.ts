import { listAssets } from '@/server/assets';
import { route } from '@/server/http';
import { getProject } from '@/server/projects';

type Context = RouteContext<'/api/projects/[projectId]/media'>;

export const GET = route(async (_request, { params }: Context) => {
  const { projectId } = await params;
  await getProject(projectId);
  return Response.json({ assets: await listAssets(projectId) });
});
