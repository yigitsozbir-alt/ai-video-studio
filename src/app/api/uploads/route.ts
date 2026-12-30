import { z } from 'zod';
import { idSchema } from '@/core/document';
import { readBody, route } from '@/server/http';
import { createUpload } from '@/server/uploads';

const createSchema = z.object({
  projectId: idSchema,
  name: z.string().max(1000),
  size: z.number().int().min(0),
});

export const POST = route(async (request) => {
  const upload = await createUpload(await readBody(request, createSchema));
  return Response.json({ upload }, { status: 201 });
});
