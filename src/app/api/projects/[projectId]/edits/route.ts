import { z } from 'zod';
import { ASPECT_RATIO_IDS } from '@/core/document';
import { FILM_SECONDS, MOST_REQUEST } from '@/core/edit';
import { createEdit, listEdits } from '@/server/edits';
import { readBody, route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/edits'>;

export const GET = route(async (_request, { params }: Context) => {
  const { projectId } = await params;
  return Response.json(await listEdits(projectId));
});

const createSchema = z.object({
  request: z.string().trim().min(1).max(MOST_REQUEST),
  aspect: z.enum(ASPECT_RATIO_IDS).nullable(),
  seconds: z.number().min(FILM_SECONDS.least).max(FILM_SECONDS.most).nullable(),
  captions: z.boolean().nullable(),
  music: z.boolean().nullable(),
  isChange: z.boolean(),
});

/** Has the AI make a film from the footage of the project. The work runs on the server. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { isChange, ...brief } = await readBody(request, createSchema);
  return Response.json({ edit: await createEdit(projectId, { brief, isChange }) }, { status: 202 });
});
