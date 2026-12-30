import { deleteEdit, getEdit } from '@/server/edits';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/edits/[editId]'>;

export const GET = route(async (_request, { params }: Context) => {
  const { projectId, editId } = await params;
  return Response.json({ edit: await getEdit(projectId, editId) });
});

/** Also stops an edit that is being made. */
export const DELETE = route(async (_request, { params }: Context) => {
  const { projectId, editId } = await params;
  await deleteEdit(projectId, editId);
  return new Response(null, { status: 204 });
});
