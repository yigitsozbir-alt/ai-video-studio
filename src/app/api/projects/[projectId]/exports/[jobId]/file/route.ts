import { finishedExport } from '@/server/exports';
import { fileResponse } from '@/server/file-response';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/exports/[jobId]/file'>;

/** Plays in the page, or downloads with ?download. */
export const GET = route(async (request, { params }: Context) => {
  const { projectId, jobId } = await params;
  const { file, downloadName } = await finishedExport(projectId, jobId);
  const isDownload = new URL(request.url).searchParams.has('download');
  return fileResponse(request, file, {
    contentType: 'video/mp4',
    immutable: true,
    downloadName: isDownload ? downloadName : undefined,
  });
});
