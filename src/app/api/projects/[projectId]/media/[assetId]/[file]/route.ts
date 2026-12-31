import { publicFile } from '@/server/assets';
import { fileResponse } from '@/server/file-response';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/media/[assetId]/[file]'>;

export const GET = route(async (request, { params }: Context) => {
  const { projectId, assetId, file: name } = await params;
  const turn = Number(new URL(request.url).searchParams.get('turn') ?? 0);
  const { file, ...options } = await publicFile(projectId, assetId, name, turn);
  return fileResponse(request, file, options);
});
