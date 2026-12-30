import { retryEdit } from '@/server/edits';
import { route } from '@/server/http';

type Context = RouteContext<'/api/projects/[projectId]/edits/[editId]/retry'>;

/** Goes on with an edit where it failed. */
export const POST = route(async (_request, { params }: Context) => {
  const { projectId, editId } = await params;
  return Response.json({ edit: await retryEdit(projectId, editId) }, { status: 202 });
});
