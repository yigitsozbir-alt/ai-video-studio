import { connection } from 'next/server';
import { ProjectList } from '@/home/ProjectList';
import { projectSummaries } from '@/server/edits';
import { Logo } from '@/ui/Logo';

export default async function HomePage() {
  // The list lives on the server's disk, so this page is never built in advance.
  await connection();
  const projects = await projectSummaries();
  return (
    <div className="mx-auto min-h-dvh max-w-6xl px-4 pb-16 sm:px-8">
      <header className="flex h-16 items-center">
        <Logo />
      </header>
      <main className="pt-4 sm:pt-8">
        <ProjectList initial={projects} />
      </main>
    </div>
  );
}
