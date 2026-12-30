import { publicFile } from '@/server/assets';
import { fileResponse } from '@/server/file-response';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/media/[assetId]/[file]'>;

export const GET = route(async (request, { params }: Context) => {
  const { projectId, assetId, file: name } = await params;
  const { file, contentType } = publicFile(projectId, assetId, name);
  return fileResponse(request, file, { contentType, immutable: true });
});
