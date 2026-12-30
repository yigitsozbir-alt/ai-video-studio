import { deleteExport } from '@/server/exports';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/exports/[jobId]'>;

export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId, jobId } = await params;
  await deleteExport(projectId, jobId);
  return new Response(null, { status: 204 });
});
