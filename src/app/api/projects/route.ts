import { z } from 'zod';
import { projectSummaries } from '@/server/edits';
import { readBody, route } from '@/server/http';
import { createProject } from '@/server/projects';

export const GET = route(async () => Response.json({ projects: await projectSummaries() }));

const createSchema = z.object({ name: z.string().trim().min(1).max(120) });

export const POST = route(async (request) => {
  const { name } = await readBody(request, createSchema);
  return Response.json({ project: await createProject(name) }, { status: 201 });
});
