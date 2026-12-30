import type { Metadata } from 'next';
import { EditorLoader } from '@/editor/EditorLoader';

export const metadata: Metadata = { title: 'Proje' };

export default async function ProjectPage({ params }: PageProps<'/projects/[projectId]'>) {
  const { projectId } = await params;
  return <EditorLoader key={projectId} projectId={projectId} />;
}
