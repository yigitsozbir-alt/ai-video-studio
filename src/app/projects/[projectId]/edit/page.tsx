import type { Metadata } from 'next';
import { EditorLoader } from '@/editor/EditorLoader';

export const metadata: Metadata = { title: 'Timeline' };

export default async function EditorRoute({ params }: PageProps<'/projects/[projectId]/edit'>) {
  const { projectId } = await params;
  return <EditorLoader key={projectId} projectId={projectId} />;
}
