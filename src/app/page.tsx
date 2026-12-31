import { connection } from 'next/server';
import { HomePage } from '@/home/HomePage';
import { projectSummaries } from '@/server/edits';

export default async function HomeRoute() {
  // The list lives on the server's disk, so this page is never built in advance.
  await connection();
  return <HomePage projects={await projectSummaries()} />;
}
