import { z } from 'zod';
import { idSchema } from '@/core/document';
import { restoreTimeline } from '@/server/edits';
import { readBody, route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/restore'>;

const restoreSchema = z.union([z.strictObject({ edit: idSchema }), z.strictObject({ kept: idSchema })]);

/** Puts an earlier film or timeline back on the timeline. The one that is there now is kept. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  return Response.json({ project: await restoreTimeline(projectId, await readBody(request, restoreSchema)) });
});
