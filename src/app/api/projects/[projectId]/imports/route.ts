import { z } from 'zod';
import { DRIVE_ID, RESOURCE_KEY } from '@/core/drive';
import { sessionOf } from '@/server/google/account';
import { importFromDrive } from '@/server/google/import';
import { readBody, route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/imports'>;

const importSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().regex(DRIVE_ID),
        resourceKey: z.string().regex(RESOURCE_KEY).nullable(),
        access: z.enum(['link', 'account']),
      }),
    )
    .min(1)
    .max(300),
});

/** Brings Google Drive files or folders into the project. The transfer runs on the server. */
export const POST = route(async (request, { params }: Context) => {
  const { projectId } = await params;
  const { items } = await readBody(request, importSchema);
  return Response.json(await importFromDrive(projectId, items, sessionOf(request)), { status: 202 });
});
