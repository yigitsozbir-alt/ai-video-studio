import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { FilmPage } from '@/film/FilmPage';
import type { ProductionRecord } from '@/film/production';
import { listAssets } from '@/server/assets';
import { listEdits } from '@/server/edits';
import { HttpError } from '@/server/errors';

const readRecord = cache(async (projectId: string): Promise<ProductionRecord> => {
  try {
    const [list, assets] = await Promise.all([listEdits(projectId), listAssets(projectId)]);
    return { projectId, assets, list };
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) notFound();
    throw error;
  }
});

export async function generateMetadata({ params }: PageProps<'/projects/[projectId]'>): Promise<Metadata> {
  const { projectId } = await params;
  return { title: (await readRecord(projectId)).list.name };
}

export default async function ProjectPage({ params }: PageProps<'/projects/[projectId]'>) {
  const { projectId } = await params;
  return <FilmPage key={projectId} record={await readRecord(projectId)} />;
}
