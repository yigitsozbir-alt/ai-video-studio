import { deleteEdit, getEdit } from '@/server/edits';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/edits/[editId]'>;

/** With the stamp of the events that the caller knows as `?known=`, they are only sent when there are new ones. */
export const GET = route(async (request, { params }: Context) => {
  const { projectId, editId } = await params;
  const known = new URL(request.url).searchParams.get('known') ?? undefined;
  return Response.json({ edit: await getEdit(projectId, editId, known) });
});

/** Also stops an edit that is being made. */
export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId, editId } = await params;
  await deleteEdit(projectId, editId);
  return new Response(null, { status: 204 });
});
