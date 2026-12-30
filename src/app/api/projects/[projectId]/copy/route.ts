import { z } from 'zod';
import { documentSchema } from '@/core/document';
import { copyAssets } from '@/server/assets';
import { readBody, route } from '@/server/http';
import { createProject } from '@/server/projects';

type Context = RouteContext<'/api/projects/[projectId]/copy'>;

const copySchema = z.object({ document: documentSchema });

/** Creates a project from the given document with the media of this one. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { document } = await readBody(request, copySchema);
  const project = await createProject(document.name, document);
  await copyAssets(projectId, project.id);
  return Response.json({ project }, { status: 201 });
});
