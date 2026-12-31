import { z } from 'zod';
import { documentSchema } from '@/core/document';
import { writeCaptions } from '@/server/captions';
import { readBody, route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/captions'>;

const writeSchema = z.strictObject({
  document: documentSchema,
  /** Listens again to footage that could not be understood before. */
  isRetry: z.boolean().default(false),
});

/** Returns the lines and changes nothing: the timeline belongs to the open editor. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { document, isRetry } = await readBody(request, writeSchema);
  return Response.json({ captions: await writeCaptions(projectId, document, isRetry) });
});
