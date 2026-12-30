import { z } from 'zod';
import { documentSchema } from '@/core/document';
import { EXPORT_QUALITIES, EXPORT_RESOLUTIONS } from '@/core/export';
import { createExport, listExports } from '@/server/exports';
import { readBody, route } from '@/server/http';
import { getProject } from '@/server/projects';

type Context = RouteContext<'/api/projects/[projectId]/exports'>;

export const GET = route(async (_request, { params }: Context) => {
  const { projectId } = await params;
  await getProject(projectId);
  return Response.json({ exports: await listExports(projectId) });
});

const createSchema = z.object({
  document: documentSchema,
  resolution: z.union(EXPORT_RESOLUTIONS.map((value) => z.literal(value))),
  quality: z.enum(EXPORT_QUALITIES),
});

/** Exports the given document rather than the saved one, so it matches the screen. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const job = await createExport(projectId, await readBody(request, createSchema));
  return Response.json({ export: job }, { status: 201 });
});
