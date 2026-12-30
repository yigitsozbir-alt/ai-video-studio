import { HttpError } from '@/server/errors';
import { route } from '@/server/http';
import { appendToUpload, cancelUpload, getUpload } from '@/server/uploads';

type Context = RouteContext<'/api/uploads/[uploadId]'>;

export const GET = route(async (_request, { params }: Context) => {
  const { uploadId } = await params;
  return Response.json({ upload: await getUpload(uploadId) });
});

/** Appends the request body at the position given in the Upload-Offset header. */
export const PATCH = route(async (request, { params }: Context) => {
  const { uploadId } = await params;
  const offset = Number(request.headers.get('upload-offset') ?? Number.NaN);
  if (!Number.isInteger(offset) || offset < 0) throw new HttpError(400, 'missing_offset', 'Yükleme konumu eksik.');
  return Response.json({ upload: await appendToUpload(uploadId, offset, request.body) });
});

export const DELETE = route(async (_request, { params }: Context) => {
  const { uploadId } = await params;
  await cancelUpload(uploadId);
  return new Response(null, { status: 204 });
});
