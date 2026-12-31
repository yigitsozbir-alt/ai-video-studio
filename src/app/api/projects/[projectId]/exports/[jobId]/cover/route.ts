import { exportCover } from '@/server/exports';
import { fileResponse } from '@/server/file-response';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/exports/[jobId]/cover'>;

/** A picture from the finished video. */
export const GET = route(async (request, { params }: Context) => {
  const { projectId, jobId } = await params;
  return fileResponse(request, await exportCover(projectId, jobId), { contentType: 'image/webp', immutable: true });
});
