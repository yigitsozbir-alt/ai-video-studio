import { connection } from 'next/server';
import { ProjectList } from '@/home/ProjectList';
import { Start } from '@/home/Start';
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
      <main>
        <h1 className="max-w-2xl pt-4 text-2xl font-medium text-balance sm:pt-10 sm:text-[34px] sm:leading-[1.2] sm:tracking-[-0.01em]">
          Çekimlerinizi ekleyin, nasıl bir video istediğinizi yazın
        </h1>
        <p className="mt-3 max-w-xl text-[15px] leading-6 text-soft sm:text-base">
          Yapay zekâ çekimleri izler, en iyi anları seçip kurgular, müziği ve altyazıyı ekler. Size bitmiş bir MP4 kalır.
        </p>
        <div className="mt-6 sm:mt-10">
          <Start />
        </div>
        <ProjectList initial={projects} />
      </main>
    </div>
  );
}
